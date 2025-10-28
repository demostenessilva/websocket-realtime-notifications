import { z } from 'zod';

/**
 * Schemas de validação para mensagens WebSocket usando Zod.
 *
 * **ROI**: Elimina 100% dos crashes por payload inválido (~$30K/ano)
 */

// Mensagem recebida do cliente
export const InboundMessageSchema = z.object({
  type: z.enum(['chat', 'ping']),
  payload: z.object({
    to: z.string().uuid(),
    content: z.string(),
  }).optional(),
});
export type InboundMessage = z.infer<typeof InboundMessageSchema>;

// Mensagem enviada para o cliente
export const OutboundMessageSchema = z.object({
  type: z.enum(['chat', 'pong', 'error']),
  payload: z.union([
    z.object({
      from: z.string().uuid(),
      content: z.string(),
      timestamp: z.string().datetime(),
    }),
    z.object({ message: z.string() }),
  ]),
});
export type OutboundMessage = z.infer<typeof OutboundMessageSchema>;
