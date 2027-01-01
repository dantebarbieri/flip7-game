import { StrictMode, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App';
import CrashScreen from '@/components/crash-screen';
import EngineGate from '@/components/engine-gate';
import HistorySync from '@/components/history-sync';
import PwaUpdatePrompt from '@/components/pwa-update-prompt';
import { SettingsProvider } from '@/hooks/use-settings';
import { SharedAccounts, accounts } from '@/lib/accounts';
import '@/lib/install';
import HomeRoute from '@/routes/home';
import './index.css';

const PlayRoute = lazy(() => import('@/routes/play'));
const OnlineRoute = lazy(() => import('@/routes/online'));
const RoomRoute = lazy(() => import('@/routes/room'));
const PartyRoute = lazy(() => import('@/routes/party'));
const ReplayRoute = lazy(() => import('@/routes/replay'));
const SharedRoute = lazy(() => import('@/routes/shared'));
const RulesRoute = lazy(() => import('@/routes/rules'));
const BotsRoute = lazy(() => import('@/routes/bots'));
const SimulatorRoute = lazy(() => import('@/routes/simulator'));
const GalleryRoute = lazy(() => import('@/routes/gallery'));
const ScorecardRoute = lazy(() => import('@/routes/scorecard'));
const SavedScorecardRoute = lazy(() => import('@/routes/saved-scorecard').then((m) => ({ default: m.SavedScorecardRoute })));
const SharedScorecardRoute = lazy(() => import('@/routes/saved-scorecard').then((m) => ({ default: m.SharedScorecardRoute })));
const TableRoute = lazy(() => import('@/routes/table'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsProvider>
      <SharedAccounts>
        <CrashScreen>
          <BrowserRouter basename={import.meta.env.BASE_URL}>
            <EngineGate>
              <Routes>
                <Route element={<App />}>
                  <Route index element={<HomeRoute />} />
                  <Route path="play/:id" element={<PlayRoute />} />
                  <Route path="online" element={<OnlineRoute />} />
                  <Route path="rooms/:code" element={<RoomRoute />} />
                  <Route path="party/:id" element={<PartyRoute />} />
                  <Route path="replay/:ref?" element={<ReplayRoute />} />
                  <Route path="shared/:token" element={<SharedRoute />} />
                  <Route path="rules" element={<RulesRoute />} />
                  <Route path="bots" element={<BotsRoute />} />
                  <Route path="simulator" element={<SimulatorRoute />} />
                  <Route path="scorecard/history/:id" element={<SavedScorecardRoute />} />
                  <Route path="scorecard/shared" element={<SharedScorecardRoute />} />
                  <Route path="scorecard/:id?" element={<ScorecardRoute />} />
                  <Route path="gallery" element={<GalleryRoute />} />
                  <Route path="gallery/table" element={<TableRoute />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </EngineGate>
          </BrowserRouter>
        </CrashScreen>
        <PwaUpdatePrompt />
        {accounts && <HistorySync />}
      </SharedAccounts>
    </SettingsProvider>
  </StrictMode>,
);
