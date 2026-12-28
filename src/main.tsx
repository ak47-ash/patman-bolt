import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ConfigErrorScreen from './components/ConfigErrorScreen';
import { isSupabaseConfigured } from './lib/supabase';
import './styles/global.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element not found');
}

createRoot(container).render(
  <React.StrictMode>
    {isSupabaseConfigured ? <App /> : <ConfigErrorScreen />}
  </React.StrictMode>,
);
