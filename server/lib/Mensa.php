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
 * Ogni presenza nel turnario costa il valore di un buono. Una persona versa pagando (in buoni o in contanti, non
 * importa) una parte di una spesa, oppure a fine mese lasciando buoni o contanti in cassa turno.
 * Ogni sostituzione segnata nel turnario aggiunge invece un buono alla tessera della cassa turno.
 *
 * Raccolte: mensa_settings/config {voucherValue, values, fundBalance, fundVouchers}, mensa_cards/{persona} {name, offset}
 * (da versare in euro = offset + costo delle presenze dalla data di avvio), mensa_expenses, mensa_receipts/{spesa_n} {image}, mensa_movements.
 *
 * La mensa di ogni turno parte spenta: una persona del turno la chiede, il Super Admin la attiva
 * (mensa_access/{turno} {status: requested|active|off}). Attivarla non dà accesso ai dati degli altri turni.
 *
 * Livelli: tutti registrano e annullano (resta traccia); dal livello 2 correggono; dal 3 eliminano.
 */
final class Mensa
{
    /** Righe "Sostituzione" del turnario: chi non è del turno non ha un conto, il suo buono va sulla tessera della cassa. */
    private const SUBSTITUTES = ['sub_1', 'sub_2', 'sub_3'];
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
            case 'fund.open':
                self::need($level, 2);
                return self::tx(static fn() => self::openFund($b, $who));
            case 'settings':
                self::need($level, 2);
                return self::tx(static fn() => self::saveSettings($b));
            case 'card':
                self::need($level, 2);
                return self::tx(static fn() => self::saveCard($b));
            case 'receipt.read':
                return self::readReceipt($b);
            case 'import.begin':
                self::need($level, 4);
                return self::tx(static fn() => self::importBegin());
            case 'import.history':
                self::need($level, 4);
                return self::tx(static fn() => self::importHistory($b));
            case 'import.finish':
                self::need($level, 4);
                return self::tx(static fn() => self::importFinish($b, $who));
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

    /** Cambia quanto deve ancora versare una persona (in euro). */
    private static function moveDue(string $personId, string $name, float $delta): void
    {
        $doc = Store::loadDoc('mensa_cards', $personId, true);
        self::write([['op' => 'set', 'c' => 'mensa_cards', 'id' => $personId, 'merge' => true, 'data' => [
            'name' => $name, 'offset' => round((float) ($doc['data']->offset ?? 0) + $delta, 2),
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

    /** Lo storico importato si consulta e basta: i saldi iniziali lo comprendono già. */
    private static function editable(string $c, mixed $id): stdClass
    {
        $d = self::existing($c, $id);
        if (!empty($d->imported)) {
            self::bad('È una registrazione della vecchia app: si può solo consultare.');
        }
        return $d;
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

    /** Valore del buono in un certo giorno: cambiarlo non tocca le presenze già passate. */
    private static function valueOn(stdClass $cfg, string $day): float
    {
        $value = null;
        foreach (is_array($cfg->values ?? null) ? $cfg->values : [] as $v) {
            if ($value === null || $v->from <= $day) {
                $value = (float) $v->value;
            }
        }
        return $value ?? (float) ($cfg->voucherValue ?? 7);
    }

    /**
     * Costo delle presenze dalla data di avvio. Non si salva da nessuna parte, quindi una correzione del turnario
     * aggiorna da sola il conto.
     */
    private static function presenceCost(string $personId): float
    {
        $cfg = self::config();
        $sum = 0.0;
        self::eachPresence([$personId], static function (string $day) use ($cfg, &$sum): void {
            $sum += self::valueOn($cfg, $day);
        });
        return round($sum, 2);
    }

    /** Buoni sulla tessera della cassa turno: quelli registrati più uno per ogni sostituzione nel turnario. */
    private static function cardVouchers(): int
    {
        $n = (int) (self::config()->fundVouchers ?? 0);
        self::eachPresence(self::SUBSTITUTES, static function () use (&$n): void {
            $n++;
        });
        return $n;
    }

    /** Chiama $fn(giorno) per ogni presenza nel turnario del turno, dalla data di avvio. */
    private static function eachPresence(array $ids, callable $fn): void
    {
        $shift = (string) ShiftScope::shift();
        $start = (string) (Store::loadDoc('mensa_access', $shift)['data']->startDate ?? '9999');
        foreach (Store::loadCollection('attendance') as $row) {
            $rec = $row['data'];
            $day = (string) ($rec->date ?? '');
            if (($rec->tillId ?? '') !== 'T' . strtoupper($shift) || $day < $start) {
                continue;
            }
            foreach ($ids as $id) {
                $status = $rec->attendanceDetails->$id ?? null;
                $here = $status !== null
                    ? in_array($status, self::PRESENT, true)
                    : in_array($id, (array) ($rec->presentStaffIds ?? []), true);
                if ($here) {
                    $fn($day);
                }
            }
        }
    }

    // --- Spese ---------------------------------------------------------------

    private static function addExpense(stdClass $b, array $who): array
    {
        $cfg = self::config();
        $amount = self::money($b->amount ?? null);
        $date = self::date($b->date ?? null);

        // Chi ha pagato e quanto; la differenza la mette la cassa turno, in contanti o con i buoni che contiene.
        $splits = [];
        $rest = $amount;
        foreach (is_array($b->splits ?? null) ? $b->splits : [] as $s) {
            $pid = Store::checkId($s->personId ?? null);
            if (isset($splits[$pid])) {
                self::bad('La stessa persona compare due volte tra chi ha pagato.');
            }
            $paid = self::money($s->amount ?? null);
            $splits[$pid] = (object) ['personId' => $pid, 'name' => self::personName($pid), 'amount' => $paid];
            $rest = round($rest - $paid, 2);
        }
        if ($rest < 0) {
            self::bad('Le persone risultano aver pagato più del totale della spesa.');
        }
        $fundVouchers = $b->fundVouchers ?? 0;
        if (!is_int($fundVouchers) || $fundVouchers < 0 || $fundVouchers > max(0, self::cardVouchers())) {
            self::bad('Sulla tessera della cassa turno non ci sono abbastanza buoni.');
        }
        $rest = round($rest - $fundVouchers * (float) ($cfg->voucherValue ?? 7), 2);
        if ($rest < 0) {
            self::bad('I buoni presi dalla cassa superano la differenza da pagare.');
        }

        // Chi è a tavola: tutti i presenti del turnario, anche se non pagano adesso.
        $people = [];
        foreach (array_slice(is_array($b->participants ?? null) ? $b->participants : [], 0, 60) as $pid) {
            $pid = Store::checkId($pid);
            $n = array_search($pid, self::SUBSTITUTES, true);
            $people[$pid] = (object) ['personId' => $pid, 'name' => $n === false ? self::personName($pid) : 'Sostituzione ' . ($n + 1)];
        }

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
            'items' => $items, 'splits' => array_values($splits), 'participants' => array_values($people), 'fundAmount' => $rest, 'fundVouchers' => $fundVouchers, 'receipts' => count($receipts),
            'by' => $who['name'], 'byId' => $who['id'], 'createdAt' => self::now(),
        ]];
        self::write($writes);
        foreach ($splits as $pid => $s) {
            self::moveDue((string) $pid, $s->name, -$s->amount);
        }
        self::moveFund(-$rest);
        self::moveFundVouchers(-$fundVouchers);
        return ['id' => $id];
    }

    /** Toglie una spesa dai conti di chi l'ha pagata e della cassa. */
    private static function refund(stdClass $e): void
    {
        foreach ($e->splits ?? [] as $s) {
            self::moveDue((string) $s->personId, (string) $s->name, (float) $s->amount);
        }
        self::moveFund((float) ($e->fundAmount ?? 0));
        self::moveFundVouchers((int) ($e->fundVouchers ?? 0));
    }

    private static function cancelExpense(stdClass $b, array $who): array
    {
        self::config();
        $e = self::editable('mensa_expenses', $b->id ?? null);
        if (!empty($e->isCancelled)) {
            return ['changed' => false];
        }
        self::refund($e);
        self::write([['op' => 'update', 'c' => 'mensa_expenses', 'id' => $b->id, 'data' => [
            'isCancelled' => true, 'cancelledBy' => $who['name'], 'cancelledAt' => self::now(),
        ]]]);
        return ['changed' => true];
    }

    /** Corregge data, descrizione e importo: la differenza va sulla cassa turno, quanto hanno pagato le persone non cambia. */
    private static function updateExpense(stdClass $b): array
    {
        self::config();
        $e = self::editable('mensa_expenses', $b->id ?? null);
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
        $e = self::editable('mensa_expenses', $b->id ?? null);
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

    private static function movement(float $signed, string $type, string $description, array $who, int $vouchers = 0, bool $opening = false): void
    {
        self::write([['op' => 'set', 'c' => 'mensa_movements', 'id' => self::newId(), 'data' => [
            'date' => self::now(), 'amount' => $signed, 'type' => $type, 'description' => $description,
            'by' => $who['name'], 'byId' => $who['id'],
        ] + ($vouchers !== 0 ? ['vouchers' => $vouchers] : []) + ($opening ? ['opening' => true] : [])]]);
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
     * Pagamento di fine mese: una persona salda il suo conto lasciando in cassa buoni, contanti o un po' e un po'.
     * Resta tra i movimenti; annullandolo la somma torna da pagare.
     */
    private static function addPayment(stdClass $b, array $who): array
    {
        $value = (float) (self::config()->voucherValue ?? 7);
        $vouchers = $b->vouchers ?? 0;
        $cash = ($b->cash ?? 0) == 0 ? 0.0 : self::money($b->cash);
        if (!is_int($vouchers) || $vouchers < 0 || $vouchers > 200 || ($vouchers === 0 && $cash === 0.0)) {
            self::bad('Indica quanti buoni o quanti contanti vengono pagati.');
        }
        $month = $b->month ?? null;
        if (!is_string($month) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $month)
            || $month > (new DateTimeImmutable('now', new DateTimeZone('Europe/Rome')))->format('Y-m')) {
            self::bad('Mese non valido.');
        }
        $id = Store::checkId($b->personId ?? null);
        $name = self::personName($id, true);
        // Evita il doppio pagamento, anche da due dispositivi insieme (la riga delle impostazioni è bloccata).
        // Un buono non si divide: l'ultimo può superare di poco il dovuto e resta in credito.
        $total = round($vouchers * $value + $cash, 2);
        $due = round((float) (Store::loadDoc('mensa_cards', $id, true)['data']->offset ?? 0) + self::presenceCost($id), 2);
        $over = round($total - $due, 2);
        if ($due <= 0 || $over > ($vouchers > 0 ? $value - 0.01 : 0)) {
            self::bad($due > 0 ? 'Il pagamento supera quanto resta da versare (' . number_format($due, 2, ',', '') . ' €).' : 'Questa persona non ha niente da versare.');
        }
        self::write([['op' => 'set', 'c' => 'mensa_movements', 'id' => self::newId(), 'data' => [
            'date' => self::now(), 'amount' => $cash, 'type' => 'PAYMENT',
            'description' => 'Mensa ' . substr($month, 5) . '/' . substr($month, 0, 4) . ': ' . $name,
            'personId' => $id, 'month' => $month, 'vouchers' => $vouchers, 'total' => $total,
            'by' => $who['name'], 'byId' => $who['id'],
        ]]]);
        self::moveDue($id, $name, -$total);
        self::moveFundVouchers($vouchers);
        self::moveFund($cash);
        return [];
    }

    /** Toglie dai saldi un movimento annullato o eliminato. */
    private static function revertMovement(stdClass $m): void
    {
        self::moveFund(-(float) $m->amount);
        self::moveFundVouchers(-(int) ($m->vouchers ?? 0));
        if ($m->type === 'PAYMENT') {
            self::moveDue((string) $m->personId, self::personName($m->personId, true), (float) $m->total);
        }
    }

    /**
     * Acquisti al bar fatti con l'utente "Cassa" del turno dalla data di avvio: li paga la cassa turno.
     * Come le presenze si ricavano dai dati del bar, quindi uno scontrino corretto o annullato aggiorna da solo il saldo.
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

    /** Primo avvio: chi gestisce il turno scrive i contanti e i buoni che ci sono davvero in cassa. Una volta sola, poi si usa la conta. */
    private static function openFund(stdClass $b, array $who): array
    {
        if (!empty(self::config()->opened)) {
            self::bad('Il fondo iniziale è già stato inserito: per correggerlo usa la conta della cassa nelle Impostazioni.');
        }
        self::write([['op' => 'update', 'c' => 'mensa_settings', 'id' => 'config', 'data' => ['opened' => true]]]);
        $b->description = 'Fondo iniziale';
        return self::adjustFund($b, $who, true);
    }

    /** Porta contanti e buoni in cassa alle quantità contate, lasciando traccia della correzione. */
    private static function adjustFund(stdClass $b, array $who, bool $first = false): array
    {
        $target = self::money($b->balance ?? null, false);
        $cfg = self::config();
        $diff = round($target + self::barSpent() - (float) ($cfg->fundBalance ?? 0), 2);
        $have = self::cardVouchers();
        $n = $b->vouchers ?? $have;
        if (!is_int($n) || abs($n) > 10000) {
            self::bad('Numero di buoni non valido.');
        }
        $extra = $n - $have;
        if ($diff === 0.0 && $extra === 0) {
            return ['changed' => false];
        }
        self::movement($diff, 'ADJUST', self::text($b->description ?? null, 160, 'Correzione saldo'), $who, $extra, $first);
        return ['changed' => true];
    }

    private static function cancelMovement(stdClass $b, array $who): array
    {
        self::config();
        $m = self::editable('mensa_movements', $b->id ?? null);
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
        $m = self::editable('mensa_movements', $b->id ?? null);
        self::write([['op' => 'delete', 'c' => 'mensa_movements', 'id' => $b->id]]);
        if (empty($m->isCancelled)) {
            self::revertMovement($m);
        }
        return [];
    }

    // --- Importazione dalla vecchia app ----------------------------------------
    // Tre passi: begin toglie una eventuale importazione precedente, history copia spese e movimenti (a blocchi),
    // finish imposta saldi e data di avvio. Si può ripetere finché il turno non registra qualcosa di suo.

    private static function importBegin(): array
    {
        self::config();
        self::importAllowed();
        $writes = [];
        foreach (['mensa_expenses', 'mensa_movements'] as $c) {
            foreach (Store::loadCollection($c) as $row) {
                // Anche il fondo del primo avvio: lo sostituisce il saldo importato.
                if (empty($row['data']->imported) && empty($row['data']->opening)) {
                    continue;
                }
                $writes[] = ['op' => 'delete', 'c' => $c, 'id' => $row['id']];
                for ($i = 0; $i < (int) ($row['data']->receipts ?? 0); $i++) {
                    $writes[] = ['op' => 'delete', 'c' => 'mensa_receipts', 'id' => $row['id'] . '_' . $i];
                }
            }
        }
        foreach (array_chunk($writes, 200) as $part) {
            self::write($part);
        }
        return [];
    }

    private static function importAllowed(): void
    {
        foreach (['mensa_expenses', 'mensa_movements'] as $c) {
            foreach (Store::loadCollection($c) as $row) {
                if (empty($row['data']->imported) && empty($row['data']->opening) && empty($row['data']->isCancelled)) {
                    self::bad('Il turno ha già registrato spese o movimenti in GESDI: importare adesso cancellerebbe i loro effetti sui saldi.');
                }
            }
        }
    }

    private static function importHistory(stdClass $b): array
    {
        self::config();
        self::importAllowed();
        $audit = static fn(stdClass $d): array => empty($d->isCancelled) ? [] : [
            'isCancelled' => true, 'cancelledBy' => self::text($d->cancelledBy ?? null, 120, ''), 'cancelledAt' => self::text($d->cancelledAt ?? null, 40, ''),
        ];
        $writes = [];
        foreach (is_array($b->expenses ?? null) ? $b->expenses : [] as $e) {
            $id = 'v_' . Store::checkId($e->id ?? null);
            $splits = $people = [];
            foreach ($e->splits ?? [] as $s) {
                $splits[] = ['personId' => $s->personId, 'name' => self::personName($s->personId), 'amount' => self::money($s->amount ?? null)];
            }
            foreach ($e->participants ?? [] as $pid) {
                $n = array_search($pid, self::SUBSTITUTES, true);
                $people[] = ['personId' => $pid, 'name' => $n === false ? self::personName($pid) : 'Sostituzione ' . ($n + 1)];
            }
            $receipts = is_array($e->receipts ?? null) ? $e->receipts : [];
            foreach ($receipts as $i => $img) {
                $writes[] = ['op' => 'set', 'c' => 'mensa_receipts', 'id' => $id . '_' . $i, 'data' => ['image' => 'data:image/jpeg;base64,' . self::jpeg($img)]];
            }
            $writes[] = ['op' => 'set', 'c' => 'mensa_expenses', 'id' => $id, 'data' => [
                'date' => self::date($e->date ?? null), 'amount' => self::money($e->amount ?? null), 'description' => self::text($e->description ?? null, 120, 'Spesa'),
                'items' => array_values(array_map(static fn($t) => mb_substr((string) $t, 0, 120), array_filter($e->items ?? [], 'is_string'))),
                'splits' => $splits, 'participants' => $people, 'fundAmount' => self::money($e->fundAmount ?? null, false), 'fundVouchers' => (int) ($e->fundVouchers ?? 0),
                'receipts' => count($receipts), 'by' => self::text($e->by ?? null, 120, 'vecchia app'), 'byId' => '',
                'createdAt' => self::text($e->createdAt ?? null, 40, (string) $e->date), 'imported' => true,
            ] + $audit($e)];
        }
        foreach (is_array($b->movements ?? null) ? $b->movements : [] as $m) {
            if (!in_array($m->type ?? null, ['DEPOSIT', 'WITHDRAWAL'], true)) {
                self::bad('Tipo di movimento non valido.');
            }
            $writes[] = ['op' => 'set', 'c' => 'mensa_movements', 'id' => 'v_' . Store::checkId($m->id ?? null), 'data' => [
                'date' => self::text($m->date ?? null, 40, ''), 'amount' => self::money($m->amount ?? null, false), 'type' => $m->type,
                'description' => self::text($m->description ?? null, 160, 'Movimento'), 'by' => self::text($m->by ?? null, 120, 'vecchia app'), 'byId' => '', 'imported' => true,
            ] + $audit($m)];
        }
        self::write($writes);
        return [];
    }

    private static function importFinish(stdClass $b, array $who): array
    {
        self::config();
        self::importAllowed();
        $start = self::date($b->startDate ?? null);
        $value = self::money($b->voucherValue ?? null);
        $cash = self::money($b->cash ?? null, false);
        $vouchers = $b->vouchers ?? null;
        if (!is_int($vouchers) || abs($vouchers) > 10000) {
            self::bad('Numero di buoni non valido.');
        }
        $writes = [];
        foreach (is_array($b->cards ?? null) ? $b->cards : [] as $c) {
            // Il saldo è quello alla data di avvio: da lì in poi si aggiunge il costo delle presenze.
            $writes[] = ['op' => 'set', 'c' => 'mensa_cards', 'id' => Store::checkId($c->personId ?? null), 'data' => [
                'name' => self::personName($c->personId), 'offset' => self::money($c->due ?? null, false),
            ]];
        }
        $writes[] = ['op' => 'set', 'c' => 'mensa_movements', 'id' => 'v_saldo-iniziale', 'data' => [
            'date' => self::now(), 'amount' => $cash, 'vouchers' => $vouchers, 'type' => 'ADJUST',
            'description' => 'Saldo iniziale portato dalla vecchia app', 'by' => $who['name'], 'byId' => $who['id'], 'imported' => true,
        ]];
        $writes[] = ['op' => 'set', 'c' => 'mensa_settings', 'id' => 'config', 'data' => [
            'voucherValue' => $value, 'values' => [(object) ['from' => '2000-01-01', 'value' => $value]], 'fundBalance' => $cash, 'fundVouchers' => $vouchers, 'opened' => true,
        ]];
        $writes[] = ['op' => 'update', 'c' => 'mensa_access', 'id' => (string) ShiftScope::shift(), 'data' => ['startDate' => $start]];
        self::write($writes);
        return [];
    }

    // --- Impostazioni e tessere ----------------------------------------------

    /** Valore del buono: vale dalle presenze di oggi in poi. */
    private static function saveSettings(stdClass $b): array
    {
        $cfg = self::config();
        $value = self::money($b->voucherValue ?? null);
        $today = (new DateTimeImmutable('now', new DateTimeZone('Europe/Rome')))->format('Y-m-d');
        $values = is_array($cfg->values ?? null) && $cfg->values !== []
            ? array_values(array_filter($cfg->values, static fn($v) => $v->from !== $today))
            : [(object) ['from' => '2000-01-01', 'value' => (float) ($cfg->voucherValue ?? 7)]];
        $values[] = (object) ['from' => $today, 'value' => $value];
        self::write([['op' => 'update', 'c' => 'mensa_settings', 'id' => 'config', 'data' => [
            'voucherValue' => $value, 'values' => $values,
        ]]]);
        return [];
    }

    /** Imposta quanto deve ancora versare una persona, in euro (es. arretrati della vecchia app). Negativo: è in credito. */
    private static function saveCard(stdClass $b): array
    {
        self::config();
        $id = Store::checkId($b->personId ?? null);
        self::write([['op' => 'set', 'c' => 'mensa_cards', 'id' => $id, 'merge' => true, 'data' => [
            'name' => self::personName($id, true), 'offset' => round(self::money($b->due ?? null, false) - self::presenceCost($id), 2),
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
