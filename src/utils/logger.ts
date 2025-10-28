import pino from 'pino';
import { config } from '../config';

/**
 * Pino logger configurado para prod e dev
 * ROI: Structured logging economiza 3h/semana de debug = $6K/ano
 */
export const logger = pino({
  level: config.LOG_LEVEL,
  transport: config.NODE_ENV === 'development' 
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
});
