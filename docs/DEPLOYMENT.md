# 🚀 Deployment Guide

## Prerequisites

- AWS Account with EKS, ElastiCache, RDS access
- Kubernetes 1.28+
- Helm 3+
- Terraform 1.5+ (optional, for IaC)
- Docker
- kubectl configured

## Local Development

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your local settings
```

### 3. Start Redis

```bash
docker run -d -p 6379:6379 redis:7-alpine
```

### 4. Run Application

```bash
# Development mode (hot-reload)
npm run dev

# Production build
npm run build
npm start
```

### 5. Test Connection

```bash
# Generate test JWT (replace with your JWT_SECRET)
node -e "console.log(require('jsonwebtoken').sign({userId:'test-123'}, 'your-jwt-secret'))"

# Connect with wscat
npm install -g wscat
wscat -c "ws://localhost:8080?token=YOUR_JWT_TOKEN"
```

## Docker Deployment

### Build Image

```bash
docker build -t websocket-notifications:latest .
```

### Run with Docker Compose

```bash
docker-compose up -d
```

### Push to Registry

```bash
# ECR
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin YOUR_ACCOUNT.dkr.ecr.us-east-1.amazonaws.com
docker tag websocket-notifications:latest YOUR_ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/websocket-notifications:latest
docker push YOUR_ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/websocket-notifications:latest
```

## Kubernetes (EKS) Deployment

### 1. Create EKS Cluster

```bash
eksctl create cluster \
  --name websocket-cluster \
  --region us-east-1 \
  --nodegroup-name websocket-nodes \
  --node-type t4g.large \
  --nodes 3 \
  --nodes-min 2 \
  --nodes-max 50 \
  --with-oidc \
  --ssh-access \
  --managed
```

### 2. Create Redis (ElastiCache)

```bash
aws elasticache create-cache-cluster \
  --cache-cluster-id websocket-redis \
  --cache-node-type cache.t4g.medium \
  --engine redis \
  --num-cache-nodes 1 \
  --cache-subnet-group-name default \
  --security-group-ids sg-xxxxxx
```

### 3. Create Kubernetes Resources

#### ConfigMap

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: websocket-config
data:
  NODE_ENV: "production"
  PORT: "8080"
  LOG_LEVEL: "info"
  HEARTBEAT_INTERVAL: "30000"
  REDIS_URL: "redis://websocket-redis.xxxxx.cache.amazonaws.com:6379"
```

#### Secret

```bash
kubectl create secret generic websocket-secrets \
  --from-literal=JWT_SECRET='your-super-secret-key'
```

#### Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: websocket-gateway
spec:
  replicas: 3
  selector:
    matchLabels:
      app: websocket-gateway
  template:
    metadata:
      labels:
        app: websocket-gateway
    spec:
      containers:
      - name: websocket
        image: YOUR_ACCOUNT.dkr.ecr.us-east-1.amazonaws.com/websocket-notifications:latest
        ports:
        - containerPort: 8080
        envFrom:
        - configMapRef:
            name: websocket-config
        - secretRef:
            name: websocket-secrets
        resources:
          requests:
            cpu: 500m
            memory: 512Mi
          limits:
            cpu: 2000m
            memory: 2Gi
        livenessProbe:
          httpGet:
            path: /health
            port: 8080
          initialDelaySeconds: 10
          periodSeconds: 30
        readinessProbe:
          httpGet:
            path: /health
            port: 8080
          initialDelaySeconds: 5
          periodSeconds: 10
```

#### Service (NLB)

```yaml
apiVersion: v1
kind: Service
metadata:
  name: websocket-service
  annotations:
    service.beta.kubernetes.io/aws-load-balancer-type: "nlb"
    service.beta.kubernetes.io/aws-load-balancer-scheme: "internet-facing"
spec:
  type: LoadBalancer
  ports:
  - port: 443
    targetPort: 8080
    protocol: TCP
  selector:
    app: websocket-gateway
```

#### HPA (Horizontal Pod Autoscaler)

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: websocket-hpa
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

### 4. Apply Resources

```bash
kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/secret.yaml
kubectl apply -f k8s/deployment.yaml
kubectl apply -f k8s/service.yaml
kubectl apply -f k8s/hpa.yaml
```

### 5. Verify Deployment

```bash
# Check pods
kubectl get pods -l app=websocket-gateway

# Check service
kubectl get svc websocket-service

# Get NLB URL
kubectl get svc websocket-service -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'
```

## Monitoring Setup

### 1. Install Prometheus

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install prometheus prometheus-community/kube-prometheus-stack
```

### 2. Configure ServiceMonitor

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: websocket-monitor
spec:
  selector:
    matchLabels:
      app: websocket-gateway
  endpoints:
  - port: metrics
    interval: 30s
```

### 3. Create Grafana Dashboard

Import dashboard ID: `14057` (Node.js Application Dashboard)

## CI/CD Pipeline (GitHub Actions)

```yaml
name: Deploy WebSocket Service

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
    - uses: actions/checkout@v3
    
    - name: Configure AWS credentials
      uses: aws-actions/configure-aws-credentials@v2
      with:
        aws-access-key-id: ${{ secrets.AWS_ACCESS_KEY_ID }}
        aws-secret-access-key: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
        aws-region: us-east-1
    
    - name: Login to ECR
      id: login-ecr
      uses: aws-actions/amazon-ecr-login@v1
    
    - name: Build and push image
      env:
        ECR_REGISTRY: ${{ steps.login-ecr.outputs.registry }}
        IMAGE_TAG: ${{ github.sha }}
      run: |
        docker build -t $ECR_REGISTRY/websocket-notifications:$IMAGE_TAG .
        docker push $ECR_REGISTRY/websocket-notifications:$IMAGE_TAG
    
    - name: Update K8s deployment
      run: |
        kubectl set image deployment/websocket-gateway \
          websocket=$ECR_REGISTRY/websocket-notifications:$IMAGE_TAG
```

## Health Checks

### Kubernetes Probes

```bash
# Liveness probe (restart if unhealthy)
curl http://POD_IP:8080/health

# Readiness probe (remove from load balancer if not ready)
curl http://POD_IP:8080/health
```

### Expected Response

```json
{
  "status": "healthy",
  "timestamp": "2024-10-28T12:00:00.000Z"
}
```

## Troubleshooting

### Pods not starting

```bash
# Check pod logs
kubectl logs -l app=websocket-gateway --tail=100

# Describe pod for events
kubectl describe pod POD_NAME
```

### High memory usage

```bash
# Check pod resource usage
kubectl top pods -l app=websocket-gateway

# Increase memory limits in deployment.yaml
```

### Connection refused

```bash
# Check service endpoints
kubectl get endpoints websocket-service

# Test from inside cluster
kubectl run -it --rm debug --image=busybox --restart=Never -- sh
wget -O- http://websocket-service:8080/health
```

## Rollback

```bash
# Rollback to previous deployment
kubectl rollout undo deployment/websocket-gateway

# Rollback to specific revision
kubectl rollout undo deployment/websocket-gateway --to-revision=2
```

## Cost Optimization

### Use Spot Instances

```bash
eksctl create nodegroup \
  --cluster=websocket-cluster \
  --name=websocket-spot \
  --node-type=t4g.large \
  --nodes=3 \
  --nodes-min=2 \
  --nodes-max=50 \
  --spot
```

**Savings**: ~70% cost reduction ($60/month → $18/month per instance)

### Right-size Resources

```bash
# Monitor actual usage
kubectl top pods -l app=websocket-gateway

# Adjust requests/limits accordingly
```

## Security Hardening

### 1. Network Policies

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: websocket-network-policy
spec:
  podSelector:
    matchLabels:
      app: websocket-gateway
  policyTypes:
  - Ingress
  - Egress
  ingress:
  - from:
    - podSelector: {}
    ports:
    - protocol: TCP
      port: 8080
  egress:
  - to:
    - podSelector: {}
    ports:
    - protocol: TCP
      port: 6379 # Redis
```

### 2. Pod Security Policy

```yaml
apiVersion: policy/v1beta1
kind: PodSecurityPolicy
metadata:
  name: websocket-psp
spec:
  privileged: false
  runAsUser:
    rule: MustRunAsNonRoot
  seLinux:
    rule: RunAsAny
  fsGroup:
    rule: RunAsAny
```

##  Conclusion

This deployment guide covers:
- ✅ Local development setup
- ✅ Docker containerization
- ✅ Kubernetes (EKS) production deployment
- ✅ Monitoring with Prometheus/Grafana
- ✅ CI/CD with GitHub Actions
- ✅ Cost optimization strategies
- ✅ Security hardening

For questions, open an issue on GitHub.
