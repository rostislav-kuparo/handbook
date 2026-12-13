import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startHandwriting } from './engine/handwriting';
import { DialogHost } from './ui/kit';
import { installSmoothScroll } from './ui/smoothScroll';
import './styles.css';

startHandwriting();
installSmoothScroll();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <DialogHost />
  </StrictMode>,
);
