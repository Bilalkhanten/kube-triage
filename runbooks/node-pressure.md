---
title: Node under memory, disk or PID pressure
hypotheses: node-pressure
---
# Node under memory, disk or PID pressure

A node that hosts the affected pods reports `MemoryPressure`, `DiskPressure` or `PIDPressure`.
The kubelet reacts by evicting pods and refusing new ones, so symptoms appear on your workload even
though the cause is the node.

## Confirm

```bash
kubectl describe node <node>                         # Conditions, Allocated resources, recent events
kubectl get pods -A -o wide --field-selector spec.nodeName=<node>
kubectl top node <node>
```

## Check

- Which pods use the most of the pressured resource? Pods without requests are evicted first.
- Disk pressure: container logs, images and ephemeral storage. Inodes count as well as bytes.
- PID pressure: a process leak or fork loop in one pod can exhaust the node.
- Is the pressure on one node or several? Several points at capacity, not at one noisy pod.
