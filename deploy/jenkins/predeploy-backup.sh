#!/bin/bash
# Respaldo de la base justo antes de desplegar. Se instala en /usr/local/bin/predeploy-backup.sh
# (dueño root) y Jenkins lo ejecuta con sudo.
#
# Lee DB_NAME del .env del backend (solo ese dato; no imprime ni guarda nada más del archivo).
# Si tu producción usa solo DATABASE_URL y no DB_NAME, exporta DB_NAME al llamar el script o edítalo aquí.
set -euo pipefail

ENV_FILE="${ENV_FILE:-/home/app/cambios-los-chamos-backend/.env}"
DEST="${BACKUP_DIR:-/home/ubuntu/backups}"
CONSERVAR="${CONSERVAR:-10}"   # cuántos respaldos pre-deploy se guardan

DB_NAME="${DB_NAME:-}"
if [ -z "$DB_NAME" ] && [ -f "$ENV_FILE" ]; then
  DB_NAME=$(grep -E '^DB_NAME=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d "\r\"'")
fi
if [ -z "$DB_NAME" ]; then
  echo "No pude determinar el nombre de la base (DB_NAME). Revisa $ENV_FILE o exporta DB_NAME." >&2
  exit 1
fi

mkdir -p "$DEST"
ARCHIVO="$DEST/pre-deploy_${DB_NAME}_$(date +%F_%H-%M-%S).sql"

sudo -u postgres pg_dump "$DB_NAME" > "$ARCHIVO"
chmod 600 "$ARCHIVO"

# Un respaldo vacío es peor que ninguno: avisar si algo salió mal
if [ ! -s "$ARCHIVO" ]; then
  echo "El respaldo quedó vacío: $ARCHIVO" >&2
  exit 1
fi
echo "Respaldo listo: $ARCHIVO ($(du -h "$ARCHIVO" | cut -f1))"

# Conservar solo los más recientes (solo toca archivos pre-deploy_*.sql de esta carpeta)
ls -1t "$DEST"/pre-deploy_*.sql 2>/dev/null | tail -n +$((CONSERVAR + 1)) | xargs -r rm -f
