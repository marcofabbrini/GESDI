<?php
declare(strict_types=1);

/**
 * Mensa di turno: buoni pasto, spese e cassa turno (separata dalla cassa del bar).
 * Le presenze sono quelle del turnario di GESDI: qui si leggono e basta.
 *
 * Tutti i dati sono del turno dell'utente collegato (vedi ShiftScope) e i conti li fa il server:
 * ogni azione aggiorna movimento e saldi nella stessa transazione, quindi due dispositivi che
 * agiscono insieme non possono contare due volte la stessa cosa.
 *
 * Ogni presenza nel turnario è una quota da un buono: si versa mettendo un buono in una spesa oppure pagando
 * a fine mese, in buoni o in contanti. La cassa turno contiene quindi contanti e buoni.
 *
 * Raccolte: mensa_settings/config {voucherValue, fundBalance, fundVouchers}, mensa_cards/{persona} {name, vouchers}
 * (quote da versare = vouchers + presenze nel turnario dalla data di avvio), mensa_expenses, mensa_receipts/{spesa_n} {image}, mensa_movements.
 *
 * La mensa di ogni turno parte spenta: una persona del turno la chiede, il Super Admin la attiva
 * (mensa_access/{turno} {status: requested|active|off}). Attivarla non dà accesso ai dati degli altri turni.
 *
 * Livelli: tutti registrano e annullano (resta traccia); dal livello 2 correggono; dal 3 eliminano.
 */
final class Mensa
{
    private const TESSERA = 'TESSERA_TURNO';
    /** Nelle spese: buoni presi da quelli in cassa turno. */
    private const FUND = 'CASSA_TURNO';
    /** Righe "Sostituzione" del turnario: i loro buoni vanno sulla Tessera Turno. */
    private const SUBSTITUTES = ['sub_1', 'sub_2', 'sub_3'];
    private const MAX_VOUCHERS = 8;
    private const MAX_RECEIPTS = 6;
    private const MAX_RECEIPT_BYTES = 1000000;

    /** @param array{id:string,data:stdClass} $actor */
    public static function handle(string $op, stdClass $b, array $actor): array
    {
        if (!Modules::isEnabled('mensa_settings')) {
            throw new ApiException(403, 'module-disabled', 'Modulo non attivo per questa sede.');
        }
        if ($op === 'info') {
            return ['shift' => ShiftScope::shift(), 'reason' => ShiftScope::reason()];
        }
        $level = Policy::userLevel($actor['data']);
        $who = ['id' => $actor['id'], 'name' => (string) ($actor['data']->name ?? '')];
        if ($op === 'access.set') {
            self::need($level, 4);
            return self::tx(static fn() => self::setAccess($b, $who));
        }
        if (ShiftScope::shift() === null) {
            throw new ApiException(403, 'mensa-reserved', 'La mensa è riservata alle persone del turno.');
        }
        if ($op === 'access.request') {
            return self::tx(static fn() => self::requestAccess($who));
        }
        if (!ShiftScope::active()) {
            throw new ApiException(403, 'mensa-inactive', 'La mensa del tuo turno non è ancora attiva.');
        }

        switch ($op) {
            case 'expense.add':
                return self::tx(static fn() => self::addExpense($b, $who));
            case 'expense.cancel':
                return self::tx(static fn() => self::cancelExpense($b, $who));
            case 'expense.update':
                self::need($level, 2);
                return self::tx(static fn() => self::updateExpense($b));
            case 'expense.delete':
                self::need($level, 3);
                return self::tx(static fn() => self::deleteExpense($b));
            case 'movement.add':
                return self::tx(static fn() => self::addMovement($b, $who));
            case 'payment.add':
                return self::tx(static fn() => self::addPayment($b, $who));
            case 'movement.cancel':
                return self::tx(static fn() => self::cancelMovement($b, $who));
            case 'movement.delete':
                self::need($level, 3);
                return self::tx(static fn() => self::deleteMovement($b));
            case 'fund.adjust':
                self::need($level, 2);
                return self::tx(static fn() => self::adjustFund($b, $who));
            case 'settings':
                self::need($level, 2);
                return self::tx(static fn() => self::saveSettings($b));
            case 'card':
                self::need($level, 2);
                return self::tx(static fn() => self::saveCard($b));
            case 'receipt.read':
                return self::readReceipt($b);
            default:
                throw new ApiException(404, 'unknown-action', 'Azione sconosciuta.');
        }
    }

    // --- Utilità -------------------------------------------------------------

    private static function need(int $level, int $min): void
    {
        if ($level < $min) {
            throw new ApiException(403, 'forbidden', 'Permessi insufficienti per questa operazione.');
        }
    }

    private static function bad(string $msg): never
    {
        throw new ApiException(422, 'bad-mensa', $msg);
    }

    /** Esegue in transazione; se un'altra richiesta tocca gli stessi dati riprova da capo. */
    private static function tx(callable $fn): array
    {
        for ($i = 1; ; $i++) {
            Db::begin();
            try {
                $r = $fn();
                Db::commit();
                return ['ok' => true] + $r;
            } catch (Throwable $e) {
                Db::rollback();
                $busy = ($e instanceof ApiException && $e->errorCode === 'conflict')
                    || ($e instanceof PDOException && in_array((string) ($e->errorInfo[1] ?? ''), ['1213', '1205', '1062'], true));
                if (!$busy || $i >= 5) {
                    throw $e;
                }
                usleep(random_int(20000, 80000) * $i);
            }
        }
    }

    /** @param array<int,array<string,mixed>> $writes */
    private static function write(array $writes): void
    {
        Store::commit([], array_map(static function (array $w): stdClass {
            if (isset($w['data'])) {
                $w['data'] = (object) $w['data'];
            }
            return (object) $w;
        }, $writes), null);
    }

    /** Impostazioni del turno, bloccate fino a fine transazione: mette in fila le operazioni sui conti. */
    private static function config(): stdClass
    {
        $doc = Store::loadDoc('mensa_settings', 'config', true);
        if ($doc === null) {
            self::write([['op' => 'set', 'c' => 'mensa_settings', 'id' => 'config', 'data' => [
                'voucherValue' => 7, 'fundBalance' => 0,
            ]]]);
            $doc = Store::loadDoc('mensa_settings', 'config', true);
        }
        return $doc['data'];
    }

    private static function moveFund(float $delta): void
    {
        $cfg = self::config();
        self::write([['op' => 'update', 'c' => 'mensa_settings', 'id' => 'config', 'data' => [
            'fundBalance' => round((float) ($cfg->fundBalance ?? 0) + $delta, 2),
        ]]]);
    }

    private static function moveFundVouchers(int $delta): void
    {
        if ($delta !== 0) {
            self::write([['op' => 'update', 'c' => 'mensa_settings', 'id' => 'config', 'data' => [
                'fundVouchers' => (int) (self::config()->fundVouchers ?? 0) + $delta,
            ]]]);
        }
    }

    private static function moveVouchers(string $personId, string $name, int $delta): void
    {
        if ($personId === self::FUND) {
            self::moveFundVouchers($delta);
            return;
        }
        $doc = Store::loadDoc('mensa_cards', $personId, true);
        self::write([['op' => 'set', 'c' => 'mensa_cards', 'id' => $personId, 'merge' => true, 'data' => [
            'name' => $name, 'vouchers' => (int) ($doc['data']->vouchers ?? 0) + $delta,
        ]]]);
    }

    private static function date(mixed $v): string
    {
        if (!is_string($v) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])
            || $v < '2020-01-01' || $v > gmdate('Y-m-d', time() + 40 * 86400)) {
            self::bad('Data non valida.');
        }
        return $v;
    }

    private static function text(mixed $v, int $max, string $default): string
    {
        $t = is_string($v) ? trim($v) : '';
        return $t === '' ? $default : mb_substr($t, 0, $max);
    }

    private static function money(mixed $v, bool $positive = true): float
    {
        if ((!is_int($v) && !is_float($v)) || !is_finite((float) $v) || abs((float) $v) > 100000 || ($positive && round((float) $v, 2) <= 0)) {
            self::bad('Importo non valido.');
        }
        return round((float) $v, 2);
    }

    /**
     * Nome di chi partecipa alla mensa di questo turno. Chi è di un altro turno non è ammesso;
     * chi ha cambiato turno resta utilizzabile solo se $former (es. per correggerne il saldo).
     */
    private static function personName(mixed $id, bool $former = false): string
    {
        $id = Store::checkId($id);
        if ($id === self::TESSERA) {
            return 'Sostituzioni';
        }
        $staff = Store::loadDoc('staff', $id);
        if ($staff !== null && ShiftScope::normalize($staff['data']->shift ?? null) === ShiftScope::shift()) {
            return (string) ($staff['data']->name ?? '');
        }
        $card = $former ? Store::loadDoc('mensa_cards', $id) : null;
        if ($card === null) {
            self::bad('Questa persona non è del tuo turno.');
        }
        return (string) ($card['data']->name ?? '');
    }

    private static function existing(string $c, mixed $id): stdClass
    {
        $doc = Store::loadDoc($c, Store::checkId($id), true);
        if ($doc === null) {
            throw new ApiException(404, 'not-found', 'Registrazione non trovata: potrebbe essere già stata eliminata.');
        }
        return $doc['data'];
    }

    private static function newId(): string
    {
        return bin2hex(random_bytes(10));
    }

    private static function now(): string
    {
        return gmdate('Y-m-d\TH:i:s\Z');
    }

    // --- Attivazione per turno -------------------------------------------------

    private static function requestAccess(array $who): array
    {
        $shift = (string) ShiftScope::shift();
        $now = Store::loadDoc('mensa_access', $shift, true)['data']->status ?? 'off';
        if ($now !== 'off') {
            return ['changed' => false];
        }
        self::write([['op' => 'set', 'c' => 'mensa_access', 'id' => $shift, 'data' => [
            'status' => 'requested', 'requestedBy' => $who['name'], 'requestedAt' => self::now(),
        ]]]);
        return ['changed' => true];
    }

    /** Attiva o spegne la mensa di un turno (Super Admin). I dati non vengono mai cancellati. */
    private static function setAccess(stdClass $b, array $who): array
    {
        $shift = $b->shift ?? null;
        if (!in_array($shift, ShiftScope::SHIFTS, true) || !is_bool($b->active ?? null)) {
            self::bad('Turno non valido.');
        }
        $data = ['status' => $b->active ? 'active' : 'off', 'decidedBy' => $who['name'], 'decidedAt' => self::now()];
        if ($b->active && !isset(Store::loadDoc('mensa_access', $shift, true)['data']->startDate)) {
            // I buoni si contano dalle presenze di questo giorno in poi.
            $data['startDate'] = (new DateTimeImmutable('now', new DateTimeZone('Europe/Rome')))->format('Y-m-d');
        }
        self::write([['op' => 'set', 'c' => 'mensa_access', 'id' => $shift, 'merge' => true, 'data' => $data]]);
        return [];
    }

    // --- Presenze (dal turnario di GESDI) --------------------------------------

    /** Stati che valgono come presenza: gli stessi usati per la quota acqua del bar. */
    private const PRESENT = ['present', 'substitution', 'sub1', 'sub2', 'sub3'];

    /**
     * Buoni maturati dalla data di avvio: uno per ogni presenza nel turnario. Non si salvano da nessuna parte,
     * quindi una correzione delle presenze aggiorna da sola il saldo. Le righe "Sostituzione" valgono per la Tessera Turno.
     */
    private static function earned(string $personId): int
    {
        $shift = (string) ShiftScope::shift();
        $start = (string) (Store::loadDoc('mensa_access', $shift)['data']->startDate ?? '9999');
        $n = 0;
        foreach (Store::loadCollection('attendance') as $row) {
            $rec = $row['data'];
            if (($rec->tillId ?? '') !== 'T' . strtoupper($shift) || (string) ($rec->date ?? '') < $start) {
                continue;
            }
            foreach ($personId === self::TESSERA ? self::SUBSTITUTES : [$personId] as $id) {
                $status = $rec->attendanceDetails->$id ?? null;
                $here = $status !== null
                    ? in_array($status, self::PRESENT, true)
                    : in_array($id, (array) ($rec->presentStaffIds ?? []), true);
                $n += $here ? 1 : 0;
            }
        }
        return $n;
    }

    // --- Spese ---------------------------------------------------------------

    private static function addExpense(stdClass $b, array $who): array
    {
        $cfg = self::config();
        $value = (float) ($cfg->voucherValue ?? 7);
        $amount = self::money($b->amount ?? null);
        $date = self::date($b->date ?? null);

        $splits = [];
        $covered = 0.0;
        foreach (is_array($b->splits ?? null) ? $b->splits : [] as $s) {
            $n = $s->vouchers ?? null;
            $pid = Store::checkId($s->personId ?? null);
            if (!is_int($n) || $n < 1 || $n > self::MAX_VOUCHERS || isset($splits[$pid])) {
                self::bad('Buoni non validi: da 1 a ' . self::MAX_VOUCHERS . ' per persona.');
            }
            $euro = round($n * $value, 2);
            if ($pid === self::FUND && $n > (int) ($cfg->fundVouchers ?? 0)) {
                self::bad('In cassa turno non ci sono abbastanza buoni.');
            }
            $splits[$pid] = (object) ['personId' => $pid, 'name' => $pid === self::FUND ? 'Buoni in cassa turno' : self::personName($pid), 'vouchers' => $n, 'amount' => $euro];
            $covered += $euro;
        }

        // Chi partecipa al pasto (scelto tra i presenti del turnario), anche se non mette buoni.
        $people = [];
        foreach (array_slice(is_array($b->participants ?? null) ? $b->participants : [], 0, 60) as $pid) {
            $pid = Store::checkId($pid);
            $n = array_search($pid, self::SUBSTITUTES, true);
            $people[$pid] = (object) ['personId' => $pid, 'name' => $n === false ? self::personName($pid) : 'Sostituzione ' . ($n + 1)];
        }
        $rest = round($amount - $covered, 2); // positivo: lo paga la cassa; negativo: l'eccedenza va in cassa

        $receipts = is_array($b->receipts ?? null) ? $b->receipts : [];
        if (count($receipts) > self::MAX_RECEIPTS) {
            self::bad('Massimo ' . self::MAX_RECEIPTS . ' foto per spesa.');
        }
        $items = [];
        foreach (array_slice(is_array($b->items ?? null) ? $b->items : [], 0, 200) as $it) {
            if (is_string($it) && trim($it) !== '') {
                $items[] = mb_substr(trim($it), 0, 120);
            }
        }

        $id = self::newId();
        $writes = [];
        foreach ($receipts as $i => $img) {
            $writes[] = ['op' => 'set', 'c' => 'mensa_receipts', 'id' => $id . '_' . $i, 'data' => ['image' => 'data:image/jpeg;base64,' . self::jpeg($img)]];
        }
        $writes[] = ['op' => 'set', 'c' => 'mensa_expenses', 'id' => $id, 'data' => [
            'date' => $date, 'amount' => $amount, 'description' => self::text($b->description ?? null, 120, 'Spesa generica'),
            'items' => $items, 'splits' => array_values($splits), 'participants' => array_values($people), 'fundAmount' => $rest, 'receipts' => count($receipts),
            'by' => $who['name'], 'byId' => $who['id'], 'createdAt' => self::now(),
        ]];
        self::write($writes);
        foreach ($splits as $pid => $s) {
            self::moveVouchers((string) $pid, $s->name, -$s->vouchers);
        }
        self::moveFund(-$rest);
        return ['id' => $id];
    }

    /** Restituisce buoni e contanti di una spesa. */
    private static function refund(stdClass $e): void
    {
        foreach ($e->splits ?? [] as $s) {
            self::moveVouchers((string) $s->personId, (string) $s->name, (int) $s->vouchers);
        }
        self::moveFund((float) ($e->fundAmount ?? 0));
    }

    private static function cancelExpense(stdClass $b, array $who): array
    {
        self::config();
        $e = self::existing('mensa_expenses', $b->id ?? null);
        if (!empty($e->isCancelled)) {
            return ['changed' => false];
        }
        self::refund($e);
        self::write([['op' => 'update', 'c' => 'mensa_expenses', 'id' => $b->id, 'data' => [
            'isCancelled' => true, 'cancelledBy' => $who['name'], 'cancelledAt' => self::now(),
        ]]]);
        return ['changed' => true];
    }

    /** Corregge data, descrizione e importo: la differenza va sulla cassa turno, i buoni non cambiano. */
    private static function updateExpense(stdClass $b): array
    {
        self::config();
        $e = self::existing('mensa_expenses', $b->id ?? null);
        if (!empty($e->isCancelled)) {
            self::bad('Una spesa annullata non si può modificare.');
        }
        $amount = self::money($b->amount ?? null);
        $diff = round($amount - (float) $e->amount, 2);
        self::write([['op' => 'update', 'c' => 'mensa_expenses', 'id' => $b->id, 'data' => [
            'date' => self::date($b->date ?? null), 'amount' => $amount,
            'description' => self::text($b->description ?? null, 120, 'Spesa generica'),
            'fundAmount' => round((float) ($e->fundAmount ?? 0) + $diff, 2),
        ]]]);
        self::moveFund(-$diff);
        return [];
    }

    private static function deleteExpense(stdClass $b): array
    {
        self::config();
        $e = self::existing('mensa_expenses', $b->id ?? null);
        if (empty($e->isCancelled)) {
            self::refund($e);
        }
        $writes = [['op' => 'delete', 'c' => 'mensa_expenses', 'id' => $b->id]];
        for ($i = 0; $i < (int) ($e->receipts ?? 0); $i++) {
            $writes[] = ['op' => 'delete', 'c' => 'mensa_receipts', 'id' => $b->id . '_' . $i];
        }
        self::write($writes);
        return [];
    }

    // --- Cassa turno ---------------------------------------------------------

    private static function movement(float $signed, string $type, string $description, array $who, int $vouchers = 0): void
    {
        self::write([['op' => 'set', 'c' => 'mensa_movements', 'id' => self::newId(), 'data' => [
            'date' => self::now(), 'amount' => $signed, 'type' => $type, 'description' => $description,
            'by' => $who['name'], 'byId' => $who['id'],
        ] + ($vouchers !== 0 ? ['vouchers' => $vouchers] : [])]]);
        self::moveFund($signed);
        self::moveFundVouchers($vouchers);
    }

    private static function addMovement(stdClass $b, array $who): array
    {
        $amount = self::money($b->amount ?? null);
        $type = $b->type ?? null;
        if (!in_array($type, ['DEPOSIT', 'WITHDRAWAL'], true)) {
            self::bad('Tipo di movimento non valido.');
        }
        self::movement($type === 'DEPOSIT' ? $amount : -$amount, $type, self::text($b->description ?? null, 160, $type === 'DEPOSIT' ? 'Versamento' : 'Prelievo'), $who);
        return [];
    }

    /**
     * Pagamento di fine mese: una persona salda le sue quote lasciando in cassa buoni, contanti o un po' e un po'.
     * Resta tra i movimenti; annullandolo le quote tornano da pagare.
     */
    private static function addPayment(stdClass $b, array $who): array
    {
        $value = (float) (self::config()->voucherValue ?? 7);
        $vouchers = $b->vouchers ?? 0;
        $cash = $b->cashQuotas ?? 0;
        if (!is_int($vouchers) || !is_int($cash) || $vouchers < 0 || $cash < 0 || $vouchers + $cash < 1 || $vouchers + $cash > 200) {
            self::bad('Indica quanti buoni o quante quote in contanti vengono pagati.');
        }
        $month = $b->month ?? null;
        if (!is_string($month) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $month)
            || $month > (new DateTimeImmutable('now', new DateTimeZone('Europe/Rome')))->format('Y-m')) {
            self::bad('Mese non valido.');
        }
        $id = Store::checkId($b->personId ?? null);
        $name = self::personName($id, true);
        // Evita il doppio pagamento, anche da due dispositivi insieme (la riga delle impostazioni è bloccata).
        $due = (int) (Store::loadDoc('mensa_cards', $id, true)['data']->vouchers ?? 0) + self::earned($id);
        if ($vouchers + $cash > $due) {
            self::bad($due > 0 ? 'Il pagamento supera le quote ancora da versare (' . $due . ').' : 'Questa persona non ha quote da versare.');
        }
        $amount = round($cash * $value, 2);
        self::write([['op' => 'set', 'c' => 'mensa_movements', 'id' => self::newId(), 'data' => [
            'date' => self::now(), 'amount' => $amount, 'type' => 'PAYMENT',
            'description' => 'Mensa ' . substr($month, 5) . '/' . substr($month, 0, 4) . ': ' . $name,
            'personId' => $id, 'month' => $month, 'vouchers' => $vouchers, 'cashQuotas' => $cash,
            'by' => $who['name'], 'byId' => $who['id'],
        ]]]);
        self::moveVouchers($id, $name, -($vouchers + $cash));
        self::moveFundVouchers($vouchers);
        self::moveFund($amount);
        return [];
    }

    /** Toglie dai saldi un movimento annullato o eliminato. */
    private static function revertMovement(stdClass $m): void
    {
        self::moveFund(-(float) $m->amount);
        self::moveFundVouchers(-(int) ($m->vouchers ?? 0));
        if ($m->type === 'PAYMENT') {
            self::moveVouchers((string) $m->personId, self::personName($m->personId, true), (int) $m->vouchers + (int) $m->cashQuotas);
        }
    }

    /**
     * Acquisti al bar fatti con l'utente "Cassa" del turno dalla data di avvio: li paga la cassa turno.
     * Come i buoni si ricavano dai dati del bar, quindi uno scontrino corretto o annullato aggiorna da solo il saldo.
     */
    private static function barSpent(): float
    {
        $shift = (string) ShiftScope::shift();
        $start = (string) (Store::loadDoc('mensa_access', $shift)['data']->startDate ?? '2999-01-01');
        $from = (new DateTimeImmutable($start, new DateTimeZone('Europe/Rome')))->getTimestamp();
        $tills = [];
        foreach (Store::loadCollection('staff') as $row) {
            if (ShiftScope::isCashbox($row['data']) && ShiftScope::normalize($row['data']->shift ?? null) === $shift) {
                $tills[$row['id']] = true;
            }
        }
        $sum = 0.0;
        foreach ($tills === [] ? [] : Store::loadCollection('orders') as $row) {
            $o = $row['data'];
            if (isset($tills[$o->staffId ?? '']) && empty($o->isDeleted) && strtotime((string) ($o->timestamp ?? '')) >= $from) {
                $sum += (float) ($o->total ?? 0);
            }
        }
        return round($sum, 2);
    }

    /** Porta contanti e buoni in cassa alle quantità contate, lasciando traccia della correzione. */
    private static function adjustFund(stdClass $b, array $who): array
    {
        $target = self::money($b->balance ?? null, false);
        $cfg = self::config();
        $diff = round($target + self::barSpent() - (float) ($cfg->fundBalance ?? 0), 2);
        $n = $b->vouchers ?? (int) ($cfg->fundVouchers ?? 0);
        if (!is_int($n) || $n < 0 || $n > 10000) {
            self::bad('Numero di buoni non valido.');
        }
        $extra = $n - (int) ($cfg->fundVouchers ?? 0);
        if ($diff === 0.0 && $extra === 0) {
            return ['changed' => false];
        }
        self::movement($diff, 'ADJUST', self::text($b->description ?? null, 160, 'Correzione saldo'), $who, $extra);
        return ['changed' => true];
    }

    private static function cancelMovement(stdClass $b, array $who): array
    {
        self::config();
        $m = self::existing('mensa_movements', $b->id ?? null);
        if (!empty($m->isCancelled)) {
            return ['changed' => false];
        }
        self::write([['op' => 'update', 'c' => 'mensa_movements', 'id' => $b->id, 'data' => [
            'isCancelled' => true, 'cancelledBy' => $who['name'], 'cancelledAt' => self::now(),
        ]]]);
        self::revertMovement($m);
        return ['changed' => true];
    }

    private static function deleteMovement(stdClass $b): array
    {
        self::config();
        $m = self::existing('mensa_movements', $b->id ?? null);
        self::write([['op' => 'delete', 'c' => 'mensa_movements', 'id' => $b->id]]);
        if (empty($m->isCancelled)) {
            self::revertMovement($m);
        }
        return [];
    }

    // --- Impostazioni e tessere ----------------------------------------------

    private static function saveSettings(stdClass $b): array
    {
        self::config();
        self::write([['op' => 'update', 'c' => 'mensa_settings', 'id' => 'config', 'data' => [
            'voucherValue' => self::money($b->voucherValue ?? null),
        ]]]);
        return [];
    }

    /** Imposta quante quote deve ancora versare una persona (es. arretrati della vecchia app). */
    private static function saveCard(stdClass $b): array
    {
        self::config();
        $n = $b->vouchers ?? null;
        $id = Store::checkId($b->personId ?? null);
        if (!is_int($n) || abs($n) > 10000 ) {
            self::bad('Saldo buoni non valido.');
        }
        self::write([['op' => 'set', 'c' => 'mensa_cards', 'id' => $id, 'merge' => true, 'data' => [
            'name' => self::personName($id, true), 'vouchers' => $n - self::earned($id),
        ]]]);
        return [];
    }

    // --- Scontrini -----------------------------------------------------------

    /** Controlla una foto ricevuta dal browser e la restituisce in base64 senza prefisso. */
    private static function jpeg(mixed $img): string
    {
        $raw = is_string($img) ? (string) preg_replace('#^data:image/jpeg;base64,#', '', $img) : '';
        if ($raw === '' || strlen($raw) > self::MAX_RECEIPT_BYTES) {
            self::bad('Foto dello scontrino troppo grande o non valida.');
        }
        $bin = base64_decode($raw, true);
        if ($bin === false || strncmp($bin, "\xFF\xD8\xFF", 3) !== 0) {
            self::bad('La foto dello scontrino non è valida.');
        }
        return $raw;
    }

    /** Legge importo, negozio e prodotti dalla foto (serve la chiave Gemini sul server). */
    private static function readReceipt(stdClass $b): array
    {
        $text = Gemini::generate(
            'Analizza la foto di uno scontrino italiano. Rispondi SOLO con un oggetto JSON, senza altro testo: '
            . '{"amount": totale pagato come numero, "description": nome del negozio, "items": [elenco sintetico dei prodotti, senza prezzi]}. '
            . 'Se un dato non si legge usa 0, "" oppure [].',
            self::jpeg($b->image ?? null)
        );
        $j = preg_match('/\{.*\}/s', $text, $m) ? json_decode($m[0], true) : null;
        if (!is_array($j)) {
            throw new ApiException(502, 'ai-error', 'Scontrino non leggibile: inserisci i dati a mano.');
        }
        return [
            'amount' => is_numeric($j['amount'] ?? null) ? max(0, round((float) $j['amount'], 2)) : 0,
            'description' => is_string($j['description'] ?? null) ? mb_substr($j['description'], 0, 120) : '',
            'items' => array_values(array_filter(is_array($j['items'] ?? null) ? $j['items'] : [], 'is_string')),
        ];
    }
}
