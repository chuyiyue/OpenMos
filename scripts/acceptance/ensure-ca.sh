#!/bin/sh
# 生成验收专用自签 CA（30 天）。只在本地 127.0.0.1 上用：给 mock-cloudmail.lvh.me
# 现签叶子证书，让 workerd 里的真实 fetch 能走 TLS 到本地模拟上游。
set -e
cd "$(dirname "$0")"
if [ ! -f acceptance-ca.pem ] || [ ! -f acceptance-ca.key ]; then
  openssl req -x509 -newkey rsa:2048 -sha256 -days 30 -nodes \
    -keyout acceptance-ca.key -out acceptance-ca.pem \
    -subj "/CN=openmos-cloudmail-acceptance-local-ca" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,digitalSignature,keyCertSign"
fi
echo "CA ready: $(pwd)/acceptance-ca.pem"

# 中继（curl 同款 TLS 栈）读 SSL_CERT_FILE 里那个 CA 包；系统根证书 + 验收自签 CA。
BUNDLE="$(pwd)/ssl-cert-file.pem"
SYSTEM="/etc/ssl/certs/ca-certificates.crt"
if [ -f "$SYSTEM" ]; then
  cat "$SYSTEM" acceptance-ca.pem > "$BUNDLE"
else
  cp acceptance-ca.pem "$BUNDLE"
fi
echo "CA bundle: $BUNDLE"
