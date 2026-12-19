#!/usr/bin/env bash
# Enforcement check for the chart's API NetworkPolicy on a kind cluster with Calico.
# Requires kind, kubectl, helm and curl. Creates only the kind cluster "kube-triage-netpol";
# `deploy/netpol/check.sh down` deletes it. Nothing here touches another cluster.
set -euo pipefail
cd "$(dirname "$0")/../.."

CLUSTER=kube-triage-netpol
CTX="kind-${CLUSTER}"
CALICO_VERSION=v3.29.3
CALICO_SHA256=9a575859428b822a224dedafc4238555b6b0f910f2abf12983f20f871860914e

if [ "${1:-}" = "down" ]; then
  kind delete cluster --name "$CLUSTER"
  exit 0
fi

k() { kubectl --context "$CTX" "$@"; }
probe() { k -n kt exec probe -- "$@"; }

kind get clusters | grep -qx "$CLUSTER" || kind create cluster --config deploy/netpol/kind-config.yaml
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "https://raw.githubusercontent.com/projectcalico/calico/${CALICO_VERSION}/manifests/calico.yaml" -o "$tmp/calico.yaml"
echo "${CALICO_SHA256}  $tmp/calico.yaml" | sha256sum -c -
k apply -f "$tmp/calico.yaml"
k -n kube-system rollout status ds/calico-node --timeout=240s
k -n kube-system rollout status deploy/calico-kube-controllers --timeout=240s
k -n kube-system rollout status deploy/coredns --timeout=240s

k apply -f deploy/netpol/targets.yaml
k -n netpol-target wait --for=condition=Ready pod/target --timeout=180s
k -n kt wait --for=condition=Ready pod/probe --timeout=180s
TARGET_IP=$(k -n netpol-target get pod target -o jsonpath='{.status.podIP}')
API_IP=$(k -n default get svc kubernetes -o jsonpath='{.spec.clusterIP}')

reach() { probe nc -z -w 3 "$1" "$2"; }

fail=0
expect() { # expect <ok|blocked> <description> <command...>
  local want=$1 desc=$2; shift 2
  if "$@" >/dev/null 2>&1; then got=ok; else got=blocked; fi
  if [ "$got" = "$want" ]; then echo "PASS  $desc ($got)"; else echo "FAIL  $desc: wanted $want, got $got"; fail=1; fi
}

# Without the policy everything is reachable, so a later block is the policy and not the network.
expect ok "before the policy: target:9090" reach "$TARGET_IP" 9090
expect ok "before the policy: target:8081" reach "$TARGET_IP" 8081

helm template kt deploy/helm/kube-triage -f deploy/helm/kube-triage/ci/lint-values.yaml \
  --set networkPolicy.enabled=true --show-only templates/networkpolicy.yaml > "$tmp/policy.yaml"
# Only the API policy is applied: it selects the probe's labels. The dashboard policy is not under test.
node -e '
  const fs=require("fs"); const docs=fs.readFileSync(process.argv[1],"utf8").split(/^---$/m);
  const api=docs.filter(d=>/^  name: .*-api$/m.test(d))[0];
  if(!api) throw new Error("no api policy rendered"); fs.writeFileSync(process.argv[1], api);
' "$tmp/policy.yaml"
k -n kt apply -f "$tmp/policy.yaml"
k -n kt get networkpolicy
sleep 10 # let Calico program the policy

expect ok      "DNS lookup through the cluster resolver" probe nslookup kubernetes.default.svc.cluster.local
expect ok      "Kubernetes API service on 443" reach "$API_IP" 443
expect ok      "connector port 9090 on an unnamed destination" reach "$TARGET_IP" 9090
expect blocked "unlisted port 8081 on the same destination" reach "$TARGET_IP" 8081
expect blocked "unlisted destination and port: 1.1.1.1:80" reach 1.1.1.1 80

exit "$fail"
