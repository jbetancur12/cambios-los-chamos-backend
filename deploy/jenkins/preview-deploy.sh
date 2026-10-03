#!/bin/bash
# Muestra qué se desplegaría, SIN cambiar lo que está corriendo (solo hace git fetch).
# Se instala en /usr/local/bin/preview-deploy.sh (dueño root) y Jenkins lo ejecuta con sudo.
#
# Uso:
#   preview-deploy.sh                    resumen legible de backend y frontend
#   preview-deploy.sh migrations-count   solo el número de migraciones nuevas del backend
set -euo pipefail

APP_USER="${APP_USER:-app}"
BACKEND_REPO="${BACKEND_REPO:-cambios-los-chamos-backend}"
FRONTEND_REPO="${FRONTEND_REPO:-cambios-los-chamos-frontend}"

en_repo() { su - "$APP_USER" -c "cd '$1' && $2"; }

if [ "${1:-}" = "migrations-count" ]; then
  en_repo "$BACKEND_REPO" "git fetch -q origin && git diff --name-only --diff-filter=A HEAD origin/main -- src/migrations | wc -l" | tr -d '[:space:]'
  echo
  exit 0
fi

for repo in "$BACKEND_REPO" "$FRONTEND_REPO"; do
  echo "================ $repo ================"
  en_repo "$repo" "git fetch -q origin"
  echo "Commit actual en el servidor : $(en_repo "$repo" 'git log -1 --format="%h %s"')"
  nuevos=$(en_repo "$repo" "git rev-list --count HEAD..origin/main")
  echo "Commits nuevos por desplegar : $nuevos"
  if [ "$nuevos" != "0" ]; then
    en_repo "$repo" "git log --format='  %h %ad %s' --date=format:'%d/%m %H:%M' HEAD..origin/main | head -25"
    echo "Archivos de dependencias que cambian:"
    en_repo "$repo" "git diff --stat HEAD origin/main -- package.json package-lock.json | tail -3" || true
  fi
done

echo "================ Migraciones nuevas (backend) ================"
nuevas=$(en_repo "$BACKEND_REPO" "git diff --name-only --diff-filter=A HEAD origin/main -- src/migrations")
if [ -z "$nuevas" ]; then echo "(ninguna)"; else echo "$nuevas"; fi
