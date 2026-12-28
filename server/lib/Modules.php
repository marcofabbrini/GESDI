<?php
declare(strict_types=1);

/**
 * Moduli (strumenti) attivabili per sede.
 *
 * Un modulo spento: l'interfaccia lo nasconde; il server restituisce vuote le sue collezioni
 * in lettura e rifiuta le scritture (Policy). Presenze, impostazioni, utenti e promemoria
 * sono sempre attivi.
 */
final class Modules
{
    /** id => [etichetta, collezioni, moduli richiesti] */
    public const DEFS = [
        'bar'                  => ['Bar e casse', ['products', 'orders', 'cash_movements', 'attendance', 'bar_credits'], []],
        'games'                => ['Giochi (tombola, analotto, lotteria, dadi)', ['tombola', 'tombola_tickets', 'tombola_wins', 'analotto', 'analotto_bets', 'analotto_extractions', 'lottery_tickets'], ['bar']],
        'calendar'             => ['Calendario turni', [], []],
        'vehicle_booking'      => ['Prenotazione mezzi', ['vehicles', 'vehicle_bookings'], []],
        'operational_vehicles' => ['Mezzi operativi e controlli', ['operational_vehicles', 'vehicle_checks'], []],
        'laundry'              => ['Lavanderia', ['laundry_items', 'laundry_entries', 'laundry_shipments'], []],
        'interventions'        => ['Interventi', ['interventions', 'intervention_typologies', 'duty_officers'], []],
        'mensa'                => ['Mensa (riservata per turno)', ['mensa_access', ...ShiftScope::COLLECTIONS], ['bar']] /* usa le presenze del turnario */,
    ];

    /** Moduli arrivati dopo: nelle sedi con una configurazione già salvata restano spenti finché non si attivano. */
    private const OPT_IN = ['mensa'];

    /** @var array<string,string>|null collezione => modulo */
    private static ?array $owner = null;

    private static function owner(): array
    {
        if (self::$owner === null) {
            self::$owner = [];
            foreach (self::DEFS as $id => $def) {
                foreach ($def[1] as $c) {
                    self::$owner[$c] = $id;
                }
            }
        }
        return self::$owner;
    }

    /** @return array<string,bool> tutti attivi */
    public static function allOn(): array
    {
        return array_fill_keys(array_keys(self::DEFS), true);
    }

    /** La collezione è utilizzabile nella sede corrente? */
    public static function isEnabled(string $collection): bool
    {
        $module = self::owner()[$collection] ?? null;
        if ($module === null) {
            return true;
        }
        $cfg = Tenant::config();
        if ($cfg === null) {
            return true;
        }
        return ($cfg['modules'][$module] ?? true) === true;
    }

    /**
     * Normalizza i moduli ricevuti: solo id noti, valori booleani, dipendenze rispettate.
     * @return array<string,bool>
     */
    public static function normalize(mixed $raw, bool $strict): array
    {
        $out = self::allOn();
        if (is_array($raw)) {
            foreach (self::OPT_IN as $id) {
                $out[$id] = false;
            }
            foreach ($raw as $id => $v) {
                if (!isset(self::DEFS[$id])) {
                    if ($strict) {
                        throw new ApiException(422, 'bad-module', 'Modulo sconosciuto: ' . (string) $id);
                    }
                    continue;
                }
                $out[$id] = $v === true || $v === 1 || $v === '1' || $v === 'true';
            }
        }
        foreach (self::DEFS as $id => $def) {
            foreach ($def[2] as $need) {
                if ($out[$id] && !$out[$need]) {
                    if ($strict) {
                        throw new ApiException(422, 'module-dependency', '"' . $def[0] . '" richiede "' . self::DEFS[$need][0] . '".');
                    }
                    $out[$id] = false;
                }
            }
        }
        return $out;
    }
}

/**
 * Dati riservati per TURNO (mensa).
 *
 * Il turno si ricava sempre dall'utente della sessione, mai da ciò che chiede il browser.
 * Ogni raccolta riservata è salvata con il turno nel nome (es. "mensa_expenses@b"): il carattere "@"
 * non è ammesso nei nomi chiesti dal client, quindi i dati di un altro turno non sono raggiungibili.
 * Senza un turno valido, o finché il Super Admin non ha attivato la mensa di quel turno
 * (mensa_access/{turno}), le letture risultano vuote e le scritture sono rifiutate.
 */
final class ShiftScope
{
    public const COLLECTIONS = ['mensa_settings', 'mensa_cards', 'mensa_expenses', 'mensa_receipts', 'mensa_movements'];
    public const SHIFTS = ['a', 'b', 'c', 'd'];

    private static ?string $shift = null;
    private static ?bool $active = null;

    /** Motivo per cui l'utente non ha accesso: 'password' | 'sede' | 'shift' | 'cashbox' | null. */
    private static ?string $reason = 'shift';

    public static function normalize(mixed $shift): string
    {
        return is_string($shift) ? strtolower(trim($shift)) : '';
    }

    /** Utente tecnico "cassa": stessa regola di utils/staff.ts. */
    public static function isCashbox(stdClass $staff): bool
    {
        return is_bool($staff->isCashbox ?? null) ? $staff->isCashbox : preg_match('/^\s*cassa(\s|$)/iu', (string) ($staff->name ?? '')) === 1;
    }

    /** Imposta il turno dell'utente collegato. $home = l'utente sta lavorando sulla propria sede. */
    public static function setFromUser(stdClass $staff, bool $home): void
    {
        self::$shift = null;
        self::$active = null;
        $shift = self::normalize($staff->shift ?? null);
        $isCashbox = self::isCashbox($staff);
        if (!$home) {
            self::$reason = 'sede';
        } elseif ($isCashbox) {
            self::$reason = 'cashbox';
        } elseif (!in_array($shift, self::SHIFTS, true)) {
            self::$reason = 'shift';
        } elseif (!is_string($staff->password ?? null) || $staff->password === '') {
            // Senza password chiunque entrerebbe scrivendo solo il nome: niente dati riservati.
            self::$reason = 'password';
        } else {
            self::$reason = null;
            self::$shift = $shift;
        }
    }

    public static function clear(): void
    {
        self::$shift = null;
        self::$reason = 'shift';
    }

    public static function shift(): ?string
    {
        return self::$shift;
    }

    /** Il Super Admin ha attivato la mensa per il turno dell'utente? */
    public static function active(): bool
    {
        if (self::$shift === null) {
            return false;
        }
        return self::$active ??= (Store::loadDoc('mensa_access', self::$shift)['data']->status ?? '') === 'active';
    }

    public static function reason(): ?string
    {
        return self::$reason;
    }

    public static function isScoped(string $collection): bool
    {
        return in_array($collection, self::COLLECTIONS, true);
    }

    /** Nome con cui la raccolta è salvata nel database; null = nessun accesso. */
    public static function physical(string $collection): ?string
    {
        if (!self::isScoped($collection)) {
            return $collection;
        }
        return !self::active() ? null : $collection . '@' . self::$shift;
    }
}
