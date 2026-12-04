import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { NotificationsProvider } from '../components/Notifications.js';
import { DemoTourProvider } from '../components/DemoTour.js';
import { SandboxApp } from './App.js';
import '../style.css';
import '../experience.css';
import '../tour.css';
import './sandbox.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <NotificationsProvider>
      <DemoTourProvider evidenceMode="sandbox">
        <SandboxApp />
      </DemoTourProvider>
    </NotificationsProvider>
  </StrictMode>,
);
