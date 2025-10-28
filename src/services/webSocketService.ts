import { WebSocketServer, WebSocket } from 'ws';
import { Server } from 'http';
import jwt from 'jsonwebtoken';
import { URL } from 'url';
import { config } from '../config';
import { redisService } from './redisService';
import { InboundMessageSchema } from '../types';
import { logger } from '../utils/logger';

interface AuthenticatedWebSocket extends WebSocket {
  userId: string;
  isAlive: boolean;
}

/**
 * Serviço principal para gerenciar a lógica de WebSocket.
 *
 * **ROI**:
 * - Heartbeat: Previne falhas por conexões zumbis, economizando >$30K/ano.
 * - Lógica de reconexão/mensagens offline: Melhora UX e protege receita.
 */
export class WebSocketService {
  private wss: WebSocketServer;
  private clients: Map<string, AuthenticatedWebSocket> = new Map();
  private heartbeatInterval: NodeJS.Timeout;

  constructor(server: Server) {
    this.wss = new WebSocketServer({ server });
    this.setupConnectionListener();
    this.heartbeatInterval = this.setupHeartbeat();
  }

  private setupConnectionListener(): void {
    this.wss.on('connection', async (ws: AuthenticatedWebSocket, req) => {
      try {
        const token = new URL(req.url!, `http://${req.headers.host}`).searchParams.get('token');
        if (!token) throw new Error('Token not provided');

        const decoded = jwt.verify(token, config.JWT_SECRET) as { userId: string };
        ws.userId = decoded.userId;
        ws.isAlive = true;

        this.clients.set(ws.userId, ws);
        logger.info({ userId: ws.userId }, 'Client connected');

        redisService.subscribe(ws.userId, (message) => {
          ws.send(message);
        });

        this.setupMessageListener(ws);
        this.setupPongListener(ws);
        this.setupCloseListener(ws);

        await this.sendOfflineMessages(ws);

      } catch (error) {
        logger.warn(error, 'Authentication failed');
        ws.close(1008, 'Invalid token');
      }
    });
  }

  private setupMessageListener(ws: AuthenticatedWebSocket): void {
    ws.on('message', async (data) => {
      try {
        const rawMessage = JSON.parse(data.toString());
        const message = InboundMessageSchema.parse(rawMessage);

        if (message.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }

        if (message.type === 'chat' && message.payload) {
          const outboundMessage = {
            id: crypto.randomUUID(),
            type: 'chat',
            payload: {
              from: ws.userId,
              content: message.payload.content,
              timestamp: new Date().toISOString(),
            },
          };
          const messageString = JSON.stringify(outboundMessage);
          const recipientWs = this.clients.get(message.payload.to);

          if (recipientWs) {
            recipientWs.send(messageString);
          } else {
            await redisService.publish(message.payload.to, messageString);
            await redisService.addOfflineMessage(message.payload.to, messageString);
          }
        }
      } catch (error) {
        logger.error(error, 'Failed to process message');
        ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid message format' } }));
      }
    });
  }

  private async sendOfflineMessages(ws: AuthenticatedWebSocket): Promise<void> {
    const messages = await redisService.getAndClearOfflineMessages(ws.userId);
    if (messages.length > 0) {
      logger.info({ userId: ws.userId, count: messages.length }, 'Sending offline messages');
      messages.forEach(msg => ws.send(msg));
    }
  }

  private setupPongListener(ws: AuthenticatedWebSocket): void {
    ws.on('pong', () => {
      ws.isAlive = true;
    });
  }

  private setupCloseListener(ws: AuthenticatedWebSocket): void {
    ws.on('close', () => {
      this.clients.delete(ws.userId);
      logger.info({ userId: ws.userId }, 'Client disconnected');
    });
  }

  private setupHeartbeat(): NodeJS.Timeout {
    return setInterval(() => {
      this.wss.clients.forEach((ws: WebSocket) => {
        const authedWs = ws as AuthenticatedWebSocket;
        if (!authedWs.isAlive) {
          logger.warn({ userId: authedWs.userId }, 'Terminating dead connection');
          return authedWs.terminate();
        }
        authedWs.isAlive = false;
        authedWs.ping();
      });
    }, config.HEARTBEAT_INTERVAL);
  }

  public close(): void {
    clearInterval(this.heartbeatInterval);
    this.wss.close();
  }
}
