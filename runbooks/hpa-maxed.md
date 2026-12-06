---
title: Autoscaler is at its maximum replicas
hypotheses: hpa-maxed
---
# Autoscaler is at its maximum replicas

The HorizontalPodAutoscaler wants more replicas than `maxReplicas` allows, so extra load is not being absorbed.

## Confirm

```bash
kubectl get hpa -n <namespace>
kubectl describe hpa <name> -n <namespace>     # ScalingLimited: TooManyReplicas
```

## Check

- Is the load real (traffic growth, a retry storm) or a symptom (slow dependency, leaking requests)?
- Would raising `maxReplicas` help, and do the nodes have room for more pods?
- Are the new pods actually becoming ready, or are they also failing?
