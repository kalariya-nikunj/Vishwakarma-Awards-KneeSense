import express from 'express';
import { createMarkerRouter } from 'kneesense-markers/server';

const app = express();
app.use('/api/marker-analysis', createMarkerRouter());
app.listen(3200, '127.0.0.1', () => console.log('Host application: http://127.0.0.1:3200'));
