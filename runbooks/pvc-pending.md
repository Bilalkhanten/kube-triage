---
title: PersistentVolumeClaim is stuck Pending
hypotheses: pvc-pending
---
# PersistentVolumeClaim is stuck Pending

A claim has not been bound to a volume, so pods that mount it stay Pending.

## Confirm

```bash
kubectl get pvc -n <namespace>
kubectl describe pvc <claim> -n <namespace>    # Events show why provisioning or binding failed
kubectl get storageclass
```

## Check

- Does the claim name a storage class that exists? A missing class leaves it Pending forever.
- With `WaitForFirstConsumer` binding, a claim stays Pending until a pod using it is scheduled.
- Is the provisioner running and does the backend have capacity?
- For a pre-created volume, do its size, access mode and class match the claim?
