
import React from 'react';
import { TombolaConfig, AnalottoConfig, LotteryConfig } from '../types';
import { BackArrowIcon, GamepadIcon, CloverIcon, DiceIcon, BoxIcon, TicketIcon } from './Icons';

interface GamesHubProps {
    onGoBack?: () => void;
    onPlayTombola: () => void;
    onPlayAnalotto?: () => void;
    onPlayDice?: () => void;
    onOpen3DViewer?: () => void; // Nuova prop
    onPlayLottery?: () => void;
    tombolaConfig?: TombolaConfig;
    /** Gli amministratori vedono la tombola anche quando è nascosta. */
    canManageTombola?: boolean;
    analottoConfig?: AnalottoConfig;
    lotteryConfig?: LotteryConfig;
}

const GamesHub: React.FC<GamesHubProps> = ({ onGoBack, onPlayTombola, onPlayAnalotto, onPlayDice, onOpen3DViewer, onPlayLottery, tombolaConfig, analottoConfig, lotteryConfig, canManageTombola }) => {
    return (
        <div className="flex flex-col min-h-screen bg-slate-50">
            {onGoBack && (
                <header className="bg-white shadow-sm p-4 flex items-center gap-2 sticky top-0 z-10">
                     <button
                        onClick={onGoBack}
                        className="flex items-center gap-2 px-4 py-2 rounded-full text-slate-500 hover:bg-slate-100 transition-colors"
                    >
                        <BackArrowIcon className="h-5 w-5" />
                        <span className="font-bold text-sm">Indietro</span>
                    </button>
                    <h1 className="text-xl font-bold text-slate-800">Extra Hub</h1>
                </header>
            )}

            <div className="flex-grow p-4 md:p-8 max-w-7xl mx-auto w-full animate-fade-in">
                {!onGoBack && (
                    <h2 className="text-2xl font-bold text-slate-800 mb-6 flex items-center gap-2">
                        <GamepadIcon className="h-8 w-8 text-yellow-500" /> Extra Hub
                    </h2>
                )}
                
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    
                    {/* CARD TOMBOLA DI NATALE */}
                    {(tombolaConfig?.visible || canManageTombola) && (
                    <div onClick={onPlayTombola} className="relative rounded-3xl shadow-xl overflow-hidden cursor-pointer transform hover:scale-105 transition-all duration-300 group border-2 border-amber-400 h-64 flex flex-col items-center justify-center bg-gradient-to-br from-red-700 via-red-800 to-green-900 text-white">
                        <div className="absolute top-0 left-0 w-full h-2 bg-amber-400"></div>
                        <div className="absolute inset-0 opacity-20 text-2xl leading-[2.5rem] tracking-[1.5rem] overflow-hidden select-none pointer-events-none" aria-hidden>{'❄ '.repeat(60)}</div>
                        <div className="text-[70px] leading-none mb-2 filter drop-shadow-lg group-hover:scale-110 transition-transform">🎄</div>
                        <h3 className="text-2xl font-black uppercase tracking-wider mb-1 text-amber-300">{tombolaConfig?.title || 'Tombola di Natale'}</h3>
                        <p className="text-red-100 text-xs font-bold mb-4 uppercase tracking-widest">
                            {tombolaConfig?.status === 'active' ? `Estrazione in corso · ${tombolaConfig.extractedNumbers?.length || 0}/90`
                                : tombolaConfig?.status === 'completed' ? 'Partita conclusa'
                                : tombolaConfig?.salesOpen ? `Montepremi €${(tombolaConfig.jackpot || 0).toFixed(2)}` : 'In preparazione'}
                        </p>
                        <div className="bg-amber-400 px-4 py-2 rounded-full text-red-900 font-black text-xs uppercase">
                            {tombolaConfig?.status === 'pending' && tombolaConfig?.salesOpen ? 'Cartelle al Bar' : 'Apri'}
                        </div>
                        {!tombolaConfig?.visible && <div className="absolute top-4 right-4 bg-black/40 text-white text-[10px] font-black uppercase px-2 py-1 rounded-full">🙈 Nascosta</div>}
                    </div>
                    )}

                    {/* CARD DADI (CHI PAGA) */}
                    <div onClick={onPlayDice} className="relative bg-white rounded-3xl shadow-xl overflow-hidden cursor-pointer transform hover:scale-105 transition-all duration-300 group border-2 border-blue-100 h-64 flex flex-col items-center justify-center">
                        <div className="absolute top-0 left-0 w-full h-2 bg-blue-500"></div>
                        <div className="text-[70px] leading-none mb-2 filter drop-shadow-lg group-hover:scale-110 transition-transform">
                            🎲
                        </div>
                        <h3 className="text-2xl font-black text-slate-800 uppercase tracking-wider mb-1">Chi Paga?</h3>
                        <p className="text-slate-400 text-xs font-bold mb-4 uppercase tracking-widest">Sfida ai Dadi</p>
                        
                        <div className="bg-blue-50 px-4 py-2 rounded-full border border-blue-100 text-blue-500 font-bold text-xs uppercase">
                            Gioca Ora
                        </div>
                    </div>

                    {/* ALTRI GIOCHI O SPAZIO LIBERO */}
                    {/* Il Visualizzatore 3D è stato rimosso come richiesto */}

                    {/* CARD LOTTERIA */}
                    {lotteryConfig?.isActive && (
                        <div onClick={onPlayLottery} className="relative bg-white rounded-3xl shadow-xl overflow-hidden cursor-pointer transform hover:scale-105 transition-all duration-300 group border-2 border-green-100 h-64 flex flex-col items-center justify-center">
                            <div className="absolute top-0 left-0 w-full h-2 bg-green-500"></div>
                            <div className="text-[70px] leading-none mb-2 filter drop-shadow-lg group-hover:scale-110 transition-transform">
                                🎟️
                            </div>
                            <h3 className="text-2xl font-black text-slate-800 uppercase tracking-wider mb-1">Lotteria</h3>
                            <p className="text-slate-400 text-xs font-bold mb-4 uppercase tracking-widest">Estrazione: {lotteryConfig.extractionDate ? new Date(lotteryConfig.extractionDate).toLocaleDateString() : 'TBD'}</p>
                            
                            <div className="bg-green-50 px-4 py-2 rounded-full border border-green-100 text-green-500 font-bold text-xs uppercase">
                                Biglietti al Bar
                            </div>
                        </div>
                    )}

                </div>
            </div>
        </div>
    );
};

export default GamesHub;
