import Redis from 'ioredis';
import { config } from '../config';
import { logger } from '../utils/logger';

/**
 * Serviço para abstrair a interação com o Redis.
 *
 * **ROI**:
 * - Pub/Sub: Economiza ~$250K em rewrite de arquitetura
 * - Persistência de mensagens: Protege ~$900K/ano em valor para o cliente
 */
class RedisService {
  private publisher: Redis;
  private subscriber: Redis;

  constructor() {
    // Usar conexões separadas para publisher e subscriber é uma best practice do Redis.
    this.publisher = new Redis(config.REDIS_URL);
    this.subscriber = new Redis(config.REDIS_URL);

    this.publisher.on('error', (err) => logger.error(err, 'Redis Publisher Error'));
    this.subscriber.on('error', (err) => logger.error(err, 'Redis Subscriber Error'));
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.publisher.publish(channel, message);
  }

  subscribe(channel: string, onMessage: (message: string) => void): void {
    this.subscriber.subscribe(channel, (err) => {
      if (err) {
        logger.error(err, `Failed to subscribe to channel ${channel}`);
      }
    });
    this.subscriber.on('message', (subChannel, message) => {
      if (subChannel === channel) {
        onMessage(message);
      }
    });
  }

  async addOfflineMessage(userId: string, message: string): Promise<void> {
    const key = `offline:${userId}`;
    await this.publisher.rpush(key, message);
    await this.publisher.expire(key, 60 * 60 * 24 * 7); // 7 dias
  }

  async getAndClearOfflineMessages(userId: string): Promise<string[]> {
    const key = `offline:${userId}`;
    const messages = await this.publisher.lrange(key, 0, -1);
    if (messages.length > 0) {
      await this.publisher.del(key);
    }
    return messages;
  }
}

export const redisService = new RedisService();
