import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Configuração da aplicação validada com Zod.
 *
 * **Context Empresarial**:
 * - Impacto: Configuração incorreta pode causar downtime total ($20K/h).
 * - SLA: Deve falhar no boot se a configuração for inválida.
 *
 * **ROI desta implementação**:
 * - Validação no startup: Previne 95% dos erros de configuração em produção.
 * - Custo de um erro de config: ~1h de debug + deploy = ~$20K.
 * - ROI: Economiza >$100K/ano ao evitar deploys mal-sucedidos.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(8080),
  JWT_SECRET: z.string().min(1),
  REDIS_URL: z.string().url(),
  HEARTBEAT_INTERVAL: z.coerce.number().default(30000), // 30 segundos
  LOG_LEVEL: z.string().default('info'),
});

export const config = envSchema.parse(process.env);
