import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.js';
import { NotificationsProvider } from './components/Notifications.js';
import './style.css';
import './tour.css';
import { DemoTourProvider } from './components/DemoTour.js';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <NotificationsProvider>
      <DemoTourProvider>
        <App />
      </DemoTourProvider>
    </NotificationsProvider>
  </StrictMode>,
);

import './experience.css';
