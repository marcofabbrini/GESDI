
import React, { useState, useEffect, useLayoutEffect, useMemo } from 'react';
import { sedeFullName } from './utils/tenant';
import { AuthApi } from './lib/db';
import SedeChooser from './components/SedeChooser';
import TillSelection from './components/TillSelection';
import TillView from './components/TillView';
import ReportsView from './components/ReportsView';
import AdminView from './components/AdminView';
import TombolaView, { useCanManageTombola } from './components/TombolaView';
import GamesHub from './components/GamesHub';
import AnalottoView from './components/AnalottoView';
import DiceGame from './components/DiceGame';
import ShiftCalendar from './components/ShiftCalendar';
import AttendanceCalendar from './components/AttendanceCalendar';
import InteractiveModelViewer from './components/InteractiveModelViewer';
import VehicleBookingView from './components/VehicleBookingView';
import OperationalVehiclesView from './components/OperationalVehiclesView';
import LaundryView from './components/LaundryView';
import MensaView from './components/MensaView';
import InterventionsView from './components/InterventionsView';
import LoginScreen from './components/LoginScreen';
import LotteryView from './components/LotteryView';
import { TILLS } from './constants';
import { AuthUser } from './types';
import { BellIcon } from './components/Icons';
import { AnalottoProvider, useAnalotto } from './contexts/AnalottoContext';
import { TombolaProvider, useTombola } from './contexts/TombolaContext';
import { TombolaService } from './services/tombolaService';
import { BarProvider, useBar } from './contexts/BarContext';
import { LotteryProvider, useLottery } from './contexts/LotteryContext';

type View = 'selection' | 'till' | 'reports' | 'admin' | 'tombola' | 'games' | 'calendar' | 'analotto' | 'dice' | 'attendance_view' | '3d_viewer' | 'vehicle_booking' | 'operational_vehicles' | 'laundry' | 'interventions' | 'lottery' | 'mensa';

const AppContent: React.FC = () => {
    const [view, setView] = useState<View>('selection');
    const [selectedTillId, setSelectedTillId] = useState<string | null>(null);
    
    // --- CONTEXT HOOKS ---
    const { 
        products, staff, orders, cashMovements, adminList, tillColors, seasonalityConfig, shiftSettings, generalSettings, attendanceRecords, activeToast, isLoading, setActiveToast,
        addProduct, updateProduct, deleteProduct, addStaff, updateStaff, deleteStaff, completeOrder, updateOrder, deleteOrders, permanentDeleteOrder,
        addCashMovement, updateCashMovement, deleteCashMovement, permanentDeleteMovement, resetCash, stockPurchase, stockCorrection,
        saveAttendance, reopenAttendance, deleteAttendance, updateTillColors, updateSeasonality, updateShiftSettings, updateGeneralSettings, sendNotification, massDelete,
        vehicles, vehicleBookings, addBooking, deleteBooking,
        operationalVehicles, vehicleChecks, reminders, toggleReminderCompletion, addVehicleCheck,
        activeBarUser, tenant, moduleEnabled
    } = useBar();

    const { 
        config: analottoConfig, bets: analottoBets, extractions: analottoExtractions, 
        placeBet: handlePlaceAnalottoBet, confirmTicket: handleConfirmAnalottoTicket, 
        runExtraction: handleAnalottoExtraction, updateConfig: handleUpdateAnalottoConfig, 
        transferFunds: handleTransferAnalottoFunds
    } = useAnalotto();

    const {
        config: tombolaConfig, tickets: tombolaTickets, createTicketsForOrder, startGame: handleTombolaStartInternal,
    } = useTombola();
    const canManageTombola = useCanManageTombola();

    const {
        config: lotteryConfig, tickets: lotteryTickets,
        buyTicket: handleBuyLotteryTicket, updateConfig: handleUpdateLotteryConfig
    } = useLottery();

    // Ogni volta che si apre un modulo (o si torna alla home) la pagina riparte dall'alto.
    // Lo scorrimento è sul documento/body (vedi index.css), quindi si azzerano entrambi.
    useLayoutEffect(() => {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
    }, [view, selectedTillId]);

    // Titolo della scheda/app con il nome della sede.
    useEffect(() => {
        document.title = tenant ? sedeFullName(tenant) : 'Gestionale VVF';
    }, [tenant]);

    // Se il modulo aperto non è attivo per questa sede (es. configurazione cambiata), torna alla home.
    useEffect(() => {
        const needs: Partial<Record<View, Parameters<typeof moduleEnabled>[0]>> = {
            till: 'bar', reports: 'bar', attendance_view: 'bar', tombola: 'games', games: 'games', analotto: 'games', dice: 'games', lottery: 'games', '3d_viewer': 'games',
            calendar: 'calendar', vehicle_booking: 'vehicle_booking', operational_vehicles: 'operational_vehicles', laundry: 'laundry', interventions: 'interventions', mensa: 'mensa',
        };
        const m = needs[view];
        if (m && !moduleEnabled(m)) setView('selection');
    }, [view, tenant]);

    // FIX IPHONE CRASH: Check if 'Notification' exists in window before accessing .permission
    const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            return Notification.permission;
        }
        return 'default';
    });

    // Operatore con cui si è fatto login: la sua etichetta compare nei log delle azioni.
    const currentUser = useMemo<AuthUser | null>(() => activeBarUser ? { email: activeBarUser.name } : null, [activeBarUser]);

    // Super Admin: ruolo dell'utente con cui si è fatto login (verificato anche dal server).
    const isSuperAdmin = useMemo(() => !!(activeBarUser && activeBarUser.role === 'super-admin'), [activeBarUser]);

    const requestNotificationPermission = async () => {
        if (typeof window === 'undefined' || !('Notification' in window)) {
            alert("Le notifiche non sono supportate su questo dispositivo/browser.");
            return;
        }
        const permission = await Notification.requestPermission();
        setNotificationPermission(permission);
        if (permission === 'granted') new Notification("Notifiche Attivate!", { body: "Riceverai avvisi dal Bar VVF." });
    };

    const handleBuyTombolaTickets = async (p: { orderId: string; staffId: string; singles: number; series: number }) => {
        const member = staff.find(s => s.id === p.staffId);
        if (member) await createTicketsForOrder({ orderId: p.orderId, playerId: p.staffId, playerName: member.name, singles: p.singles, series: p.series });
    };

    const handleTombolaStart = async () => {
        await handleTombolaStartInternal();
        await sendNotification("TOMBOLA DI NATALE INIZIATA! 🎄", "L'estrazione è partita. Corri a controllare le tue cartelle!", "Sistema");
    };

    // --- RENDER CONTENT ---
    
    // 1. Loading
    if (isLoading) return <div className="flex items-center justify-center min-h-dvh"><div className="animate-spin rounded-full h-16 w-16 border-b-2 border-primary"></div></div>;

    // 2. Global Login Check
    if (!activeBarUser) {
        return <LoginScreen onLoginSuccess={() => setView('selection')} />;
    }

    // Super Admin della sede principale: prima si sceglie il distaccamento, poi si accede agli strumenti.
    if (tenant?.canSwitch && !AuthApi.workingSede()) {
        return <SedeChooser />;
    }

    const renderContent = () => {
        switch (view) {
            case 'till': return <TillView 
                till={TILLS.find(t=>t.id===selectedTillId)!} 
                onGoBack={() => { setSelectedTillId(null); setView('selection'); }} 
                onRedirectToAttendance={() => setView('attendance_view')}
                products={products} 
                allStaff={staff} 
                allOrders={orders} 
                onCompleteOrder={completeOrder} 
                tillColors={tillColors} 
                onSaveAttendance={(t, i, d, c, det, sub) => saveAttendance(t, i, d, c, det, sub)} 
                onPlaceAnalottoBet={handlePlaceAnalottoBet} 
                tombolaConfig={tombolaConfig} 
                tombolaTickets={tombolaTickets} 
                onBuyTombolaTickets={handleBuyTombolaTickets} 
                lotteryConfig={lotteryConfig}
                lotteryTickets={lotteryTickets}
                onBuyLotteryTicket={async (staffId, quantity) => {
                    const member = staff.find(s => s.id === staffId);
                    if (member) await handleBuyLotteryTicket(staffId, member.name, quantity);
                }}
                attendanceRecords={attendanceRecords}
                generalSettings={generalSettings}
            />;
            case 'reports': return <ReportsView onGoBack={() => setView('selection')} products={products} staff={staff} orders={orders} generalSettings={generalSettings} attendanceRecords={attendanceRecords} />;
            case 'lottery': return <LotteryView onGoBack={() => setView('games')} config={lotteryConfig} tickets={lotteryTickets} staff={staff} />;
            case 'tombola': 
                if (!tombolaConfig) return <div className="flex items-center justify-center min-h-dvh"><div className="animate-spin rounded-full h-16 w-16 border-b-2 border-primary"></div></div>;
                return <TombolaView onGoBack={() => setView('games')} staff={staff} onStartGame={handleTombolaStart} onOpenSettings={() => setView('admin')} />;
            case 'analotto': return <AnalottoView onGoBack={() => setView('selection')} config={analottoConfig} bets={analottoBets} extractions={analottoExtractions} staff={staff} onPlaceBet={handlePlaceAnalottoBet} onRunExtraction={handleAnalottoExtraction} isSuperAdmin={isSuperAdmin} onTransferFunds={(amount) => handleTransferAnalottoFunds(amount)} onUpdateConfig={handleUpdateAnalottoConfig} onConfirmTicket={handleConfirmAnalottoTicket} />;
            case 'dice': return <DiceGame onGoBack={() => setView('selection')} staff={staff} shiftSettings={shiftSettings} attendanceRecords={attendanceRecords} />;
            case 'games': return <GamesHub onGoBack={() => setView('selection')} onPlayTombola={() => setView('tombola')} onPlayAnalotto={() => setView('analotto')} onPlayDice={() => setView('dice')} onOpen3DViewer={() => setView('3d_viewer')} onPlayLottery={() => setView('lottery')} tombolaConfig={tombolaConfig} analottoConfig={analottoConfig} lotteryConfig={lotteryConfig} canManageTombola={canManageTombola} />;
            case 'calendar': return <ShiftCalendar onGoBack={() => setView('selection')} tillColors={tillColors} shiftSettings={shiftSettings} />;
            case '3d_viewer': return <InteractiveModelViewer onGoBack={() => setView('games')} />;
            case 'attendance_view': return <AttendanceCalendar 
                onGoBack={() => setView('selection')} 
                attendanceRecords={attendanceRecords} 
                staff={staff} 
                tillColors={tillColors} 
                isSuperAdmin={isSuperAdmin} 
                shiftSettings={shiftSettings} 
                onSaveAttendance={(t, i, d, c, det, sub) => saveAttendance(t, i, d, c, det, sub)}
                onReopenAttendance={isSuperAdmin ? reopenAttendance : undefined}
                onDeleteRecord={isSuperAdmin ? deleteAttendance : undefined}
            />;
            case 'vehicle_booking': return <VehicleBookingView 
                onGoBack={() => setView('selection')}
                vehicles={vehicles}
                bookings={vehicleBookings}
                staff={staff}
                onAddBooking={addBooking}
                onDeleteBooking={deleteBooking}
                isSuperAdmin={isSuperAdmin}
                vehicleChecks={vehicleChecks}
                onAddCheck={addVehicleCheck}
            />;
            case 'operational_vehicles': return <OperationalVehiclesView onGoBack={() => setView('selection')} />;
            case 'laundry': return <LaundryView onGoBack={() => setView('selection')} staff={staff} />;
            case 'mensa': return <MensaView onGoBack={() => setView('selection')} onOpenAttendance={() => setView('attendance_view')} />;
            case 'interventions': return <InterventionsView onGoBack={() => setView('selection')} staff={staff} isSuperAdmin={isSuperAdmin} />;
            case 'admin': return <AdminView 
                onGoBack={() => setView('selection')} orders={orders} tills={TILLS} tillColors={tillColors} products={products} staff={staff} cashMovements={cashMovements}
                onUpdateTillColors={updateTillColors} onDeleteOrders={async (ids, em) => { await deleteOrders(ids, em); await TombolaService.removeTicketsForOrders(ids).catch(e => console.error('Tombola: cartelle non rimosse', e)); }} onPermanentDeleteOrder={permanentDeleteOrder} onUpdateOrder={updateOrder}
                onAddProduct={(p) => addProduct(p, currentUser?.email || 'admin')} onUpdateProduct={updateProduct} onDeleteProduct={deleteProduct}
                onAddStaff={addStaff} onUpdateStaff={updateStaff} onDeleteStaff={deleteStaff}
                onAddCashMovement={addCashMovement} onUpdateMovement={updateCashMovement} onDeleteMovement={deleteCashMovement} onPermanentDeleteMovement={permanentDeleteMovement}
                onStockPurchase={stockPurchase} onStockCorrection={stockCorrection} onResetCash={resetCash} onMassDelete={massDelete}
                isAuthenticated={true} currentUser={currentUser} onLogin={() => {}} onLogout={() => setView('selection')}
                adminList={adminList}
                tombolaConfig={tombolaConfig} onNavigateToTombola={() => setView('tombola')}
                lotteryConfig={lotteryConfig} onUpdateLotteryConfig={handleUpdateLotteryConfig}
                seasonalityConfig={seasonalityConfig} onUpdateSeasonality={updateSeasonality}
                shiftSettings={shiftSettings} onUpdateShiftSettings={updateShiftSettings}
                attendanceRecords={attendanceRecords} onDeleteAttendance={deleteAttendance} onSaveAttendance={(t, i, d, c, det, sub) => saveAttendance(t, i, d, c, det, sub)} onReopenAttendance={reopenAttendance}
                generalSettings={generalSettings} onUpdateGeneralSettings={updateGeneralSettings}
                onSendNotification={(t,b,tg) => sendNotification(t, b, currentUser?.email || 'Sistema')}
            />;
            case 'selection': default: return <TillSelection 
                tills={TILLS} 
                onSelectTill={(id) => { setSelectedTillId(id); setView('till'); }} 
                onSelectReports={() => setView('reports')} 
                onSelectAdmin={() => setView('admin')} 
                onSelectGames={() => setView('games')} 
                onSelectTombola={() => setView('tombola')} 
                onSelectCalendar={() => setView('calendar')} 
                onSelectAttendance={() => setView('attendance_view')} 
                onSelectFleet={() => setView('vehicle_booking')}
                onSelectLaundry={() => setView('laundry')}
                onSelectMensa={() => setView('mensa')}
                onSelectInterventions={() => setView('interventions')}
                onSelectOperationalVehicles={() => setView('operational_vehicles')}
                tillColors={tillColors} 
                seasonalityConfig={seasonalityConfig} 
                shiftSettings={shiftSettings} 
                tombolaConfig={tombolaConfig} 
                isSuperAdmin={isSuperAdmin} 
                notificationPermission={notificationPermission} 
                onRequestNotification={requestNotificationPermission} 
                reminders={reminders}
                onToggleReminder={toggleReminderCompletion}
                operationalVehicles={operationalVehicles}
                vehicles={vehicles}
                vehicleChecks={vehicleChecks}
            />;
        }
    };

    return (
        <div className="min-h-dvh bg-slate-100 text-slate-800 relative safe-area-padding">
            {activeToast && (
                <div className="fixed top-4 left-1/2 transform -translate-x-1/2 z-[1000] w-[90%] max-w-md animate-slide-up mt-[env(safe-area-inset-top)]">
                    <div className="bg-white rounded-xl shadow-2xl border-l-8 border-yellow-400 p-4 flex items-start gap-4">
                        <div className="bg-yellow-100 p-2 rounded-full flex-shrink-0"><BellIcon className="h-6 w-6 text-yellow-600" /></div>
                        <div className="flex-grow">
                            <h4 className="font-black text-slate-800 uppercase text-sm mb-1">{activeToast.title}</h4>
                            <p className="text-slate-600 text-sm leading-snug">{activeToast.body}</p>
                            <span className="text-[10px] text-slate-400 mt-2 block">{new Date(activeToast.timestamp).toLocaleTimeString()}</span>
                        </div>
                        <button onClick={() => setActiveToast(null)} className="text-slate-400 hover:text-slate-600">&times;</button>
                    </div>
                </div>
            )}
            {renderContent()}
        </div>
    );
};

const App: React.FC = () => {
    return (
        <BarProvider>
            <AnalottoProvider>
                <TombolaProvider>
                    <LotteryProvider>
                        <AppContent />
                    </LotteryProvider>
                </TombolaProvider>
            </AnalottoProvider>
        </BarProvider>
    );
};

export default App;
