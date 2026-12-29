# Security

Please report a security problem in this package to **security@brokersocket.com**, with "Security" in the subject, rather than in a public issue. Include the version, the runtime and how to reproduce it. We'll reply within two business days.

If your API key may have leaked, roll it at once on the dashboard's **API key** page: see [rolling the key](https://docs.brokersocket.com/authentication#rolling-the-key). If someone else could trade with it, engage the kill switch. If a webhook's signing secret may have leaked, rotate it on the dashboard's **Webhooks** page (or with `client.webhooks.rotateSecret(id)`) and deploy the new one within the 24 hours the old one keeps signing.

Only the latest release gets security fixes while the package is below 1.0.
