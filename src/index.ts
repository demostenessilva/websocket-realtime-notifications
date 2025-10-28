import express from 'express';
import http from 'http';
import { config } from './config';
import { WebSocketService } from './services/webSocketService';
import { logger } from './utils/logger';

/**
 * Ponto de entrada da aplicação.
 *
 * **ROI**:
 * - Health check: Essencial para K8s, mantém SLA de 99.95% uptime
 * - Graceful shutdown: Previne perda de dados em deploy
 */
const app = express();
const server = http.createServer(app);

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'healthy', timestamp: new Date().toISOString() });
});

const wsService = new WebSocketService(server);

server.listen(config.PORT, () => {
  logger.info(`Server listening on port ${config.PORT}`);
});

const gracefulShutdown = () => {
  logger.info('Shutting down gracefully...');
  wsService.close();
  server.close(() => {
    logger.info('Server closed.');
    process.exit(0);
  });
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
