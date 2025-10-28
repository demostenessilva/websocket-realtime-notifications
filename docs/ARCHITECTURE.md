# 🏗️ Architecture Documentation

## System Overview

This WebSocket Notification System is designed to handle **1 million+ concurrent connections** with guaranteed message delivery and automatic reconnection.

## Architecture Diagram

```
                                ┌──────────────────────────────────┐
                                │         API Services             │
                                │ (Generates events)               │
                                └───────────────┬──────────────────┘
                                                │ 1. INSERT INTO notifications
                                      ┌─────────▼──────────┐
                                      │ PostgreSQL (RDS)   │
                                      │ - notifications    │
                                      │   (Outbox Table)   │
                                      └─────────┬──────────┘
                                                │ 2. CDC / Poller
                                      ┌─────────▼──────────┐
                                      │ Notification       │
                                      │ Dispatcher Service │
                                      └─────────┬──────────┘
                                                │ 3. PUBLISH to Redis
┌───────────┐                         ┌─────────▼──────────┐
│   USERS   │                         │ Redis (ElastiCache)│
└─────┬─────┘                         │ - Pub/Sub Channels │
      │ wss:// (TLS 1.3)              └─────────┬──────────┘
┌─────▼─────┐                                   │ 4. Fan-out
│    AWS    │
│    NLB    │
└─────┬─────┘
      │
┌─────▼─────────────────────────────────────────────────────┐
│ Kubernetes Cluster (EKS)                                  │
│                                                           │
│  ┌────────────┐   ┌────────────┐              ┌────────┐ │
│  │ WS Gateway │   │ WS Gateway │     ...      │ WS Gw  │ │
│  │ (Node.js)  │   │ (Node.js)  │ (20+ Pods)   │(Node.js)│ │
│  └────────────┘   └────────────┘              └────────┘ │
│      (Handles 50k conn/pod)                              │
└──────────────────────────────────────────────────────────┘
```

## Design Patterns

### 1. Gateway Pattern
- **Purpose**: Isolate WebSocket connection management from business logic
- **Benefits**:
  - Stateless gateways can scale horizontally
  - Easy to replace/update without affecting business logic
  - Clear separation of concerns

### 2. Pub/Sub Pattern
- **Technology**: Redis Pub/Sub
- **Purpose**: Enable communication between multiple gateway instances
- **Benefits**:
  - Decoupling: Publishers don't need to know subscribers
  - Scalability: Add instances without configuration changes
  - Low latency: < 10ms message delivery

### 3. Outbox Pattern
- **Technology**: PostgreSQL
- **Purpose**: Guarantee 100% message delivery
- **Benefits**:
  - Atomicity: Message persisted with business transaction
  - Reliability: No message loss even if Redis is down
  - Consistency: Single source of truth

### 4. Heartbeat Pattern
- **Technology**: WebSocket Ping/Pong
- **Purpose**: Detect and remove zombie connections
- **Benefits**:
  - Resource management: Free memory/file descriptors
  - Reliability: Clients know connection is alive
  - Cost savings: ~$30K/year preventing crashes

## Technology Stack Rationale

| Technology | Rationale | Alternatives Considered |
|------------|-----------|------------------------|
| **Node.js** | Non-blocking I/O ideal for WebSockets | Go (more complex), Java (higher memory) |
| **TypeScript** | Type safety prevents runtime errors | JavaScript (no type safety) |
| **ws** | Battle-tested, lightweight | socket.io (heavier, more features than needed) |
| **Redis** | Pub/Sub < 10ms latency | Kafka (overkill, 100ms latency) |
| **Zod** | Runtime validation, TypeScript integration | Joi (no TS integration), Yup (less strict) |
| **Pino** | Fastest Node.js logger | Winston (slower), Bunyan (less maintained) |

## Scaling Strategy

### Horizontal Scaling

```
1M connections = 20 pods × 50k connections/pod

Cost breakdown:
- 20x t4g.large (spot): $1,200/month
- EKS control plane: $73/month
- Redis (cache.t4g.medium): $150/month
- NLB + data transfer: $800/month
TOTAL: $2,500/month
```

### Autoscaling

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: websocket-gateway-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: websocket-gateway
  minReplicas: 2
  maxReplicas: 50
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 80
```

## Security

### Authentication Flow

```
1. Client requests JWT from Auth Service
2. Auth Service validates credentials, returns JWT (exp: 24h)
3. Client connects: wss://api.com?token=JWT_TOKEN
4. Gateway validates JWT signature
5. Gateway extracts userId from JWT payload
6. Connection established, subscribed to userId channel
```

### Input Validation

```typescript
// Every incoming message is validated with Zod
const message = InboundMessageSchema.parse(rawMessage);
// If invalid → throws → client receives error message
```

### Network Security

- **TLS 1.3**: All WebSocket connections encrypted
- **VPC**: All services within AWS VPC
- **Security Groups**: Only necessary ports exposed
- **Non-root Docker**: Container runs as non-root user

## Monitoring & Observability

### Metrics (Prometheus)

```
# Connection metrics
websocket_connections_total{pod="gateway-1"} 48234
websocket_connections_active{pod="gateway-1"} 47890

# Message metrics
websocket_messages_sent_total{pod="gateway-1"} 1234567
websocket_messages_received_total{pod="gateway-1"} 987654
websocket_messages_failed_total{pod="gateway-1"} 12

# Latency
websocket_message_latency_ms_p99{pod="gateway-1"} 187
```

### Alerts

```yaml
# Alert if any pod has > 55k connections (capacity: 50k)
- alert: WebSocketHighConnections
  expr: websocket_connections_active > 55000
  for: 5m
  labels:
    severity: warning
  annotations:
    summary: "Pod {{ $labels.pod }} has {{ $value }} connections (> 55k)"

# Alert if p99 latency > 500ms
- alert: WebSocketHighLatency
  expr: websocket_message_latency_ms_p99 > 500
  for: 2m
  labels:
    severity: critical
  annotations:
    summary: "p99 latency is {{ $value }}ms (> 500ms SLO)"
```

## Disaster Recovery

### Reconnection Strategy

**Client-side**:
```javascript
let reconnectAttempts = 0;
const maxAttempts = 10;
const baseDelay = 1000; // 1s

function connect() {
  const ws = new WebSocket('wss://api.com?token=' + jwt);
  
  ws.onclose = () => {
    if (reconnectAttempts < maxAttempts) {
      const delay = baseDelay * Math.pow(2, reconnectAttempts); // Exponential backoff
      setTimeout(connect, delay);
      reconnectAttempts++;
    }
  };
}
```

**Server-side**:
```typescript
// On reconnect, send offline messages
const offlineMessages = await redis.getOfflineMessages(userId);
offlineMessages.forEach(msg => ws.send(msg));
```

### Data Persistence

- **Hot data**: Redis (online users, recent messages)
- **Cold data**: PostgreSQL (notifications table, TTL 30 days)
- **Backup**: Daily RDS snapshots (retention: 7 days)

## Performance Tuning

### Node.js Optimization

```bash
# Increase max file descriptors (Linux)
ulimit -n 65536

# Node.js flags for production
node --max-old-space-size=4096 dist/index.js
```

### Redis Optimization

```
# redis.conf
maxmemory 2gb
maxmemory-policy allkeys-lru
tcp-backlog 511
timeout 300
```

### Load Balancer Optimization

```
# NLB supports millions of concurrent TCP connections
# No configuration needed, scales automatically
```

## References

- [WebSocket RFC 6455](https://tools.ietf.org/html/rfc6455)
- [Redis Pub/Sub Documentation](https://redis.io/topics/pubsub)
- [Outbox Pattern](https://microservices.io/patterns/data/transactional-outbox.html)
- [AWS EKS Best Practices](https://aws.github.io/aws-eks-best-practices/)
