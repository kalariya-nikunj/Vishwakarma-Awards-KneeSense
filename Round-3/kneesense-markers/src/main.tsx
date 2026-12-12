import {createRoot} from 'react-dom/client';
import {MarkerAnalysis} from './index.js';
import './tailwind.css';
import './pages/research.css';
import './standalone.css';

createRoot(document.getElementById('root')!).render(<MarkerAnalysis />);
