---
title: Reset two factor authentication
description: Restore access to a self hosted Uniffy account when the authenticator is lost and no admin can reset it. Run the reset command on Kubernetes and review the audit entry.
sidebar:
  label: Account Recovery
  order: 14
---

If a person loses their authenticator, use the first of these options that is available:

1. **Recovery code.** The person signs in with one of the ten codes that were shown when two factor authentication was set up. They can create new codes in their account settings.
2. **Organization admin.** An owner or admin of the organization resets two factor authentication on the members page.
3. **Platform operator.** An operator can reset accounts that belong to no organization. To reset another platform operator, a second operator must confirm within ten minutes.
4. **Command line.** If no admin or operator can sign in, reset the account with the command on this page. It requires access to the cluster or the server.

The command does not reset passwords. Use the password reset in the app.

## Run the command

Run the command in a backend pod:

```bash
kubectl exec -n uniffy -it deploy/uniffy-backend \
  -- env UNIFFY_BREAK_GLASS_ENABLED=1 \
     python -m uniffy mfa reset \
       --user-email alice@example.com \
       --operator bob@example.com \
       --reason "device lost, ticketed as INC-4821"
```

- `--user-email` is the account that you reset.
- `--operator` identifies you, for example with your email address. Without it, the command uses `UNIFFY_BREAK_GLASS_OPERATOR`. If both are missing, it refuses to run.
- `--reason` explains the reset.
- `--yes` skips the confirmation, for use in a script.

The command runs only if `UNIFFY_BREAK_GLASS_ENABLED=1` is set. Otherwise it exits with status 2. Set the variable for this one command, as shown, and not in the values file.

### If no backend pod is running

Create a Job from the backend Deployment. It uses the same image, settings and credentials:

```bash
kubectl -n uniffy get deployment uniffy-backend -o json | jq '
  .spec.template as $pod | {
    apiVersion: "batch/v1", kind: "Job",
    metadata: { name: "uniffy-mfa-reset", namespace: "uniffy" },
    spec: {
      backoffLimit: 0, ttlSecondsAfterFinished: 600,
      template: ($pod
        | .spec.restartPolicy = "Never"
        | del(.spec.topologySpreadConstraints)
        | .spec.containers[0] |= (
            del(.startupProbe, .readinessProbe, .livenessProbe, .lifecycle)
            | .env += [{ name: "UNIFFY_BREAK_GLASS_ENABLED", value: "1" }]
            | .args = ["python", "-m", "uniffy", "mfa", "reset", "--yes",
                "--user-email", "alice@example.com",
                "--operator", "bob@example.com",
                "--reason", "device lost, ticketed as INC-4821"]))
    }
  }' | kubectl apply -f -
kubectl -n uniffy wait --for=condition=complete job/uniffy-mfa-reset --timeout=120s
kubectl -n uniffy logs job/uniffy-mfa-reset
```

Kubernetes deletes the Job ten minutes after it has finished.

The command needs the database and the master key. If they are not available, restore them first.

## Result

The command makes these changes in one transaction:

- It removes the two factor setup and all recovery codes of the account.
- It signs the person out on all devices and removes them from active calls. Open live editing connections close within 30 seconds.
- It writes the audit entry `auth.mfa_break_glass_reset` with the account, the operator, the reason and the time.

At the next sign in, the person enters the password. If the organization or the platform requires two factor authentication, they must set it up again and receive new recovery codes. For platform operators this is required by default.

The person receives no email about this reset. Inform them yourself.

If the reason contains confidential information, remove the command from your shell history.
