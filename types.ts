
export type Shift = 'a' | 'b' | 'c' | 'd';
export type UserRole = 'super-admin' | 'admin' | 'manager' | 'standard';
export type AttendanceStatus = 'present' | 'sub1' | 'sub2' | 'sub3' | 'substitution' | 'mission' | 'sick' | 'leave' | 'rest' | 'permit' | 'absent';

export interface Product {
    id: string;
    name: string;
    price: number;
    category: string;
    description?: string;
    stock: number;
    isFavorite: boolean;
    icon?: string;
    costPrice?: number;
}

export interface Till {
    id: string;
    name: string;
    shift: Shift;
}

export interface StaffMember {
    id: string;
    name: string;
    shift: Shift;
    rcSubGroup?: number;
    icon?: string;
    role?: UserRole | string;
    username?: string;
    /** Utente tecnico "cassa" (non è una persona). Se assente vale la regola sul nome: vedi utils/staff.ts */
    isCashbox?: boolean;
    /** Mai valorizzata in lettura: il server non invia password. Si imposta solo in scrittura. */
    password?: string;
    /** Calcolata dal server: indica se l'utente ha una password impostata. */
    hasPassword?: boolean;
    photoUrl?: string;
    grade?: string;
    lastSeen?: string;
}

export interface OrderItem {
    product: Product;
    quantity: number;
}

export interface Order {
    id: string;
    items: OrderItem[];
    total: number;
    timestamp: string;
    staffId: string;
    staffName?: string;
    tillId: string;
    /** Parte dello scontrino pagata con il credito bar (il totale è già al netto). */
    creditUsed?: number;
    isDeleted?: boolean;
    deletedBy?: string;
    deletedAt?: string;
}

export interface CashMovement {
    id: string;
    amount: number;
    reason: string;
    timestamp: string;
    type: 'deposit' | 'withdrawal';
    category?: 'bar' | 'tombola' | 'analotto';
    isDeleted?: boolean;
    deletedBy?: string;
    deletedAt?: string;
}

export interface AdminUser {
    id: string;
    email: string;
    timestamp: string;
}

export interface TillColors {
    [tillId: string]: string;
}

export interface SeasonalityConfig {
    startDate?: string;
    endDate?: string;
    preset?: 'custom' | 'christmas' | 'easter' | 'summer' | 'halloween';
    animationType?: 'none' | 'snow' | 'rain' | 'float';
    emojis?: string[];
    opacity?: number;
    backgroundColor?: string;
}

export interface ShiftSettings {
    anchorDate: string;
    anchorShift: Shift;
}

export interface GeneralSettings {
    waterQuotaPrice: number;
}

export interface AttendanceRecord {
    id: string;
    date: string;
    tillId: string;
    presentStaffIds: string[];
    timestamp: string;
    closedAt?: string;
    closedBy?: string;
    attendanceDetails?: Record<string, AttendanceStatus>;
    substitutionNames?: Record<string, string>;
}

/** Movimento del credito bar di una persona: positivo = accredito (es. premio tombola), negativo = speso al bar. */
export interface BarCreditEntry {
    id: string;
    staffId: string;
    staffName: string;
    amount: number;
    reason: string;
    timestamp: string;
    source: 'tombola' | 'acquisto' | 'storno' | 'manuale';
    orderId?: string;
}

export type TombolaPrizeId = 'ambo' | 'terno' | 'quaterna' | 'cinquina' | 'tombola' | 'tombolino';

/** Premio: quota % del montepremi, importo fisso in euro oppure premio in natura. */
export interface TombolaPrize {
    id: TombolaPrizeId;
    enabled: boolean;
    mode: 'percent' | 'fixed' | 'item';
    value: number;
    item?: string;
}

export type TombolaExtractionMode = 'manual' | 'auto' | 'bag';

export interface TombolaConfig {
    title?: string;
    /** Visibile a tutti (menu Giochi, pagina principale e cassa). Spenta: la vedono solo gli amministratori. */
    visible?: boolean;
    /** pending = vendite / attesa, active = estrazione in corso, completed = partita conclusa */
    status: 'pending' | 'active' | 'completed';
    salesOpen?: boolean;
    maxTickets: number;
    maxTicketsPerPerson?: number;
    minTicketsToStart: number;
    ticketPriceSingle: number;
    ticketPriceBundle: number;
    bundleEnabled?: boolean;
    /** Percentuale dell'incasso destinata al montepremi (il resto resta al bar). */
    jackpotPercent?: number;
    prizes: TombolaPrize[];
    extractionMode?: TombolaExtractionMode;
    autoIntervalSec?: number;
    autoRunning?: boolean;
    eventDate?: string | null;
    /** Calcolato dalle cartelle vendute (non salvato). */
    jackpot: number;
    lastExtraction: string;
    extractedNumbers: number[];
    gameStartTime?: string | null;
    /** Premi già pagati (id premio). */
    paidPrizes?: TombolaPrizeId[];
    /** Come è stato consegnato ogni premio in denaro. */
    prizePayments?: Partial<Record<TombolaPrizeId, 'credit' | 'cash' | 'item'>>;
    rules?: string;
}

export interface TombolaTicket {
    id: string;
    playerId: string;
    playerName: string;
    numbers: number[];
    /** 3 righe da 5 numeri. */
    rows?: number[][];
    serieId?: string;
    orderId?: string;
    purchaseTime: string;
    pricePaid?: number;
}

export interface TombolaWin {
    id: string;
    ticketId: string;
    playerName: string;
    type: string;
    numbers: number[];
    timestamp: string;
}

export interface AnalottoConfig {
    jackpot: number;
    lastExtraction: string;
    rules?: string;
    extractionSchedule?: string;
}

export type AnalottoWheel = 'APS' | 'Campagnola' | 'Autoscala' | 'Autobotte' | 'Direttivo';

export interface AnalottoBet {
    id: string;
    playerId: string;
    playerName: string;
    numbers: number[];
    wheels: AnalottoWheel[];
    amount: number;
    status: 'pending' | 'active' | 'completed';
    timestamp: string;
}

export interface AnalottoExtraction {
    id: string;
    timestamp: string;
    numbers: Record<string, number[]>;
}

export type CheckDay = 'Lunedì' | 'Martedì' | 'Mercoledì' | 'Giovedì' | 'Venerdì' | 'Sabato' | 'Domenica';

export interface Vehicle {
    id: string;
    plate: string;
    model: string;
    fuelType: string;
    checkDay?: CheckDay;
    photoUrl?: string;
    customChecklist?: string[];
}

export type OperationalVehicleType = 'APS' | 'ABP' | 'POL' | 'CA/PU' | 'AV' | 'AF' | 'RIBA' | 'CARRELLO' | 'ALTRO';

export interface VehicleItem {
    id: string;
    name: string;
    quantity: number;
    expirationDate?: string;
}

export interface VehicleCompartment {
    id: string;
    name: string;
    items: VehicleItem[];
}

export interface OperationalVehicle {
    id: string;
    plate: string;
    model: string;
    type: OperationalVehicleType;
    checkDay: CheckDay;
    notes?: string;
    photoUrl?: string;
    compartments: VehicleCompartment[];
}

export interface VehicleCheck {
    id: string;
    vehicleId: string;
    vehicleName: string;
    date: string;
    timestamp: string;
    shift: string;
    status: 'ok' | 'issues';
    missingItems?: { compartmentName: string, itemName: string, quantity: number }[];
    notes?: string;
}

export interface VehicleBooking {
    id: string;
    vehicleId: string;
    vehicleName: string;
    startDate: string;
    endDate: string;
    requesterType: 'internal' | 'external';
    internalStaffId?: string;
    requesterName: string;
    externalGrade?: string;
    externalLocation?: string;
    serviceType: 'Sostituzione personale' | 'Missione' | 'Servizio Comando' | 'Altro';
    destination: string;
    timestamp: string;
    isCancelled?: boolean;
    cancelledBy?: string;
    cancelledAt?: string;
}

export interface LaundryItemDef {
    id: string;
    name: string;
}

export interface LaundryEntry {
    id: string;
    date: string;
    staffId: string;
    staffName: string;
    shift: string;
    items: { name: string, quantity: number }[];
    totalItems: number;
    timestamp: string;
    shipmentId?: string;
}

export interface LaundryShipmentItem {
    name: string;
    staffName: string;
    totalQuantity: number;
    returnedQuantity: number;
}

export interface LaundryShipment {
    id: string;
    sentDate: string;
    timestamp: string;
    items: LaundryShipmentItem[];
    status: 'in_transit' | 'completed';
    notes?: string;
}

export interface Intervention {
    id: string;
    interventionNumber?: string;
    date: string;
    exitTime: string;
    returnTime: string;
    typology: string;
    notes?: string;
    requesterName?: string;
    addressType?: string;
    street?: string;
    number?: string;
    municipality: string;
    locality?: string;
    teamLeaderId?: string;
    teamLeaderName: string;
    isExternalLeader?: boolean;
    dutyOfficer?: string;
    shift: Shift;
    timestamp: string;
    isDeleted?: boolean;
    deletedBy?: string;
    deletedAt?: string;
}

export interface InterventionTypology {
    id: string;
    name: string;
}

export interface DutyOfficer {
    id: string;
    name: string;
}

export interface Reminder {
    id: string;
    text: string;
    type: 'recurring' | 'spot' | 'monthly';
    dayOfWeek?: number;
    monthlyDetail?: 'first-day' | 'last-day';
    date?: string;
    completedDates: string[];
    createdAt: string;
}

export interface CustomRole {
    id: string;
    label: string;
    level: number;
}

export interface MonthlyClosure {
    id: string;
    payments: {
        a: boolean;
        b: boolean;
        c: boolean;
        d: boolean;
    };
}

export interface AppNotification {
    id: string;
    title: string;
    body: string;
    timestamp: string;
}

export interface LotteryPrize {
    id: string;
    name: string;
    winningNumber?: number;
}

export interface LotteryConfig {
    isActive: boolean;
    ticketPrice: number;
    extractionDate: string;
    prizes: LotteryPrize[];
    extractedNumbers: number[];
}

export interface LotteryTicket {
    id: string;
    playerId: string;
    playerName: string;
    ticketNumber: number;
    purchaseTime: string;
    pricePaid: number;
}

/** Operatore autenticato: `email` contiene l'etichetta (nome) usata nei log di chi esegue le azioni. */
export interface AuthUser {
    email?: string | null;
}

// --- Mensa di turno -----------------------------------------------------------

/** Attivazione della mensa per un turno: la chiede una persona del turno, la concede il Super Admin. */
export interface MensaAccess {
    status: 'requested' | 'active' | 'off';
    requestedBy?: string;
    requestedAt?: string;
    decidedBy?: string;
    decidedAt?: string;
    /** I buoni si contano dalle presenze di questo giorno in poi. */
    startDate?: string;
}

/** Cassa turno: contanti (al lordo degli acquisti al bar, vedi barPurchases) e buoni lasciati dalle persone. */
export interface MensaSettings {
    voucherValue: number; fundBalance: number; fundVouchers: number;
    /** Fondo iniziale già inserito (o portato dalla vecchia app). */
    opened?: boolean;
    /** Valori del buono nel tempo, dal più vecchio: ogni presenza costa quello del suo giorno. */
    values?: { from: string; value: number }[];
}

/** `offset` (euro) va sommato al costo delle presenze del turnario: vedi amountDue in utils/mensa.ts */
export interface MensaCard { name: string; offset: number }

export interface MensaExpense {
    id: string;
    date: string;
    amount: number;
    description: string;
    items: string[];
    /** Chi ha pagato e quanto, in buoni o contanti. */
    splits: { personId: string; name: string; amount: number }[];
    participants: { personId: string; name: string }[];
    /** Differenza pagata dalla cassa turno: contanti e buoni. */
    fundAmount: number;
    fundVouchers: number;
    /** Numero di foto dello scontrino. */
    receipts: number;
    by: string;
    byId: string;
    createdAt: string;
    /** Portata dalla vecchia app: si consulta e basta, i saldi iniziali la comprendono già. */
    imported?: boolean;
    isCancelled?: boolean;
    cancelledBy?: string;
    cancelledAt?: string;
}

export interface MensaMovement {
    id: string;
    date: string;
    /** Con segno: positivo = entrata. */
    amount: number;
    type: 'DEPOSIT' | 'WITHDRAWAL' | 'ADJUST' | 'PAYMENT';
    /** Buoni entrati (o usciti) dalla cassa turno. */
    vouchers?: number;
    /** Solo per i pagamenti di fine mese. */
    personId?: string;
    month?: string;
    /** Valore in euro di buoni e contanti insieme. */
    total?: number;
    description: string;
    by: string;
    byId: string;
    /** Portata dalla vecchia app: si consulta e basta, i saldi iniziali la comprendono già. */
    imported?: boolean;
    isCancelled?: boolean;
    cancelledBy?: string;
    cancelledAt?: string;
}
