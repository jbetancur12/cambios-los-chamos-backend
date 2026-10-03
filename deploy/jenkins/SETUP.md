# Jenkins para desplegar Cambios Los Chamos

Jenkins corre en el mismo VPS de producción y se usa **solo para desplegar** (botón, programar a una hora,
historial). Las pruebas se corren en otro lado (tu máquina o un CI en la nube), no en este servidor.

## Cómo queda

```
Tú (navegador, por túnel SSH) ──► Jenkins (127.0.0.1:8080, solo local)
                                      │  sudo, solo estos scripts fijos
                                      ▼
   preview-deploy.sh · predeploy-backup.sh · deploy-all.sh · deploy-backend.sh · deploy-frontend.sh
```

El `Jenkinsfile` de este repo hace, en orden: validar parámetros → revisar commits y migraciones pendientes →
(si hay migraciones) pedir aprobación → esperar hasta la hora elegida → respaldo `pg_dump` → desplegar →
verificar que `/health` responda.

## Seguridad: lo importante

- Jenkins escucha **solo en 127.0.0.1**: no hay interfaz expuesta a internet. Se entra con un túnel SSH.
- El usuario `jenkins` solo puede ejecutar con sudo los 5 scripts listados en `jenkins-deploy.sudoers`.
  No tiene terminal root.
- Quien tenga la cuenta admin de Jenkins puede **desplegar a producción**: contraseña larga y única.
- Mantén Jenkins actualizado (`sudo apt update && sudo apt upgrade`); es software con vulnerabilidades
  publicadas con frecuencia.
- Si algún día se expone con Nginx/HTTPS, activa autenticación, desactiva el acceso anónimo y restringe por IP.

## 1. Instalar (en el VPS, como `ubuntu`)

> Los comandos de la clave y el repositorio de Jenkins cambian de vez en cuando. Si alguno falla, copia la
> versión vigente de https://www.jenkins.io/doc/book/installing/linux/ (sección Debian/Ubuntu).

```bash
sudo apt update
sudo apt install -y fontconfig openjdk-17-jre

sudo wget -O /usr/share/keyrings/jenkins-keyring.asc https://pkg.jenkins.io/debian-stable/jenkins.io-2023.key
echo "deb [signed-by=/usr/share/keyrings/jenkins-keyring.asc] https://pkg.jenkins.io/debian-stable binary/" \
  | sudo tee /etc/apt/sources.list.d/jenkins.list > /dev/null
sudo apt update
sudo apt install -y jenkins
```

Comprueba que el puerto 8080 esté libre antes de seguir: `ss -ltnp | grep 8080` (si algo lo usa, cambia
`JENKINS_PORT` abajo).

### Que escuche solo en local

```bash
sudo systemctl edit jenkins
```

Pega esto, guarda y sal:

```ini
[Service]
Environment="JENKINS_LISTEN_ADDRESS=127.0.0.1"
Environment="JENKINS_PORT=8080"
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now jenkins
sudo systemctl status jenkins --no-pager | head -5
ss -ltnp | grep 8080        # debe mostrar 127.0.0.1:8080, NO 0.0.0.0:8080
```

## 2. Instalar los scripts de apoyo y los permisos

Desde la raíz del repo del backend en el servidor (o copiando los archivos de `deploy/jenkins/`):

```bash
sudo install -o root -g root -m 0755 deploy/jenkins/preview-deploy.sh   /usr/local/bin/preview-deploy.sh
sudo install -o root -g root -m 0755 deploy/jenkins/predeploy-backup.sh  /usr/local/bin/predeploy-backup.sh

sudo install -o root -g root -m 0440 deploy/jenkins/jenkins-deploy.sudoers /etc/sudoers.d/jenkins-deploy
sudo visudo -cf /etc/sudoers.d/jenkins-deploy      # debe decir: parsed OK
```

Los scripts `deploy-all.sh`, `deploy-backend.sh` y `deploy-frontend.sh` ya existen en `/usr/local/bin/`.
Verifica que su dueño sea `root` y que solo root pueda editarlos (si el usuario `jenkins` pudiera modificarlos,
tendría root):

```bash
ls -l /usr/local/bin/deploy-*.sh /usr/local/bin/preview-deploy.sh /usr/local/bin/predeploy-backup.sh
```

Prueba los permisos sin desplegar nada:

```bash
sudo -u jenkins sudo /usr/local/bin/preview-deploy.sh
```

Debe mostrar los commits y migraciones pendientes **sin pedir contraseña**.

> `predeploy-backup.sh` lee `DB_NAME` de `/home/app/cambios-los-chamos-backend/.env`. Si tu producción usa solo
> `DATABASE_URL`, ajusta el script (variable `DB_NAME`) y prueba con `sudo /usr/local/bin/predeploy-backup.sh`
> antes de usarlo desde Jenkins. Los respaldos van a `/home/ubuntu/backups` y se conservan los 10 más recientes.

## 3. Primer ingreso

Desde tu computador abre un túnel (déjalo abierto mientras uses Jenkins):

```bash
ssh -L 8080:127.0.0.1:8080 ubuntu@IP_DEL_VPS
```

Abre http://localhost:8080. La contraseña inicial:

```bash
sudo cat /var/lib/jenkins/secrets/initialAdminPassword
```

1. "Install suggested plugins".
2. Crea tu usuario admin con una contraseña larga.
3. **Manage Jenkins → Security**: desactiva "Allow anonymous read access" (o deja "Logged-in users can do anything"
   sin lectura anónima).
4. **Manage Jenkins → Nodes → Built-In Node**: pon `Number of executors` en 2 (un build en espera por hora no
   debe bloquear otro).

## 4. Crear el job

1. **New Item** → nombre `deploy-cambios-los-chamos` → **Pipeline**.
2. **Pipeline → Definition: Pipeline script from SCM → SCM: Git**.
3. **Repository URL**: `git@github.com:jbetancur12/cambios-los-chamos-backend.git`.
4. **Credentials**: el repo es privado. Crea una *deploy key* de solo lectura:
   - En el VPS: `sudo -u jenkins ssh-keygen -t ed25519 -f /var/lib/jenkins/.ssh/github_deploy -N ""`
   - Copia la **pública** (`.pub`) en GitHub → repo del backend → Settings → Deploy keys (sin permiso de escritura).
   - En Jenkins: Credentials → Add → *SSH Username with private key* → usuario `git` → pega la **privada**.
   - Y acepta la huella de GitHub una vez: `sudo -u jenkins ssh -i /var/lib/jenkins/.ssh/github_deploy -T git@github.com`.
5. **Branch Specifier**: `*/main`. **Script Path**: `Jenkinsfile`.
6. Guarda. La primera vez, ejecuta **Build Now** una vez para que Jenkins lea los parámetros (el primer build
   puede fallar o no mostrar el formulario: es normal en pipelines con parámetros).

## 5. Usarlo

**Build with Parameters**:

| Parámetro | Para qué |
|---|---|
| `QUE_DESPLEGAR` | backend y frontend (como `deploy-all.sh`), solo backend o solo frontend |
| `HORA` | `HH:MM` hora de Colombia. Vacío = ahora. Si ya pasó hoy, se programa para mañana |
| `RESPALDO` | `pg_dump` antes de desplegar el backend (recomendado: déjalo activo) |
| `SOLO_REVISAR` | Solo muestra commits y migraciones nuevas; **no despliega nada** |
| `HEALTH_URL` | URL que debe responder 200 al final |

**Primer uso recomendado:** ejecuta con `SOLO_REVISAR` activado. Verás exactamente qué se desplegaría. Para la
primera subida de Cobranzas debe aparecer la lista de 6 migraciones de `docs/DEPLOY_CHECKLIST.md`.

Si hay migraciones nuevas, Jenkins se detiene a pedir tu aprobación (botón "Sí, desplegar") **antes** de esperar
la hora. Si programaste una hora, el build queda en espera: puedes cancelarlo desde la interfaz.

## Qué no cubre

- **Pruebas:** este job no corre `npm test`. Córrelas antes (en local: `npm test` en el backend) o añade un CI.
- **Rollback automático:** si falla la migración no se aplica ninguna (transacción única) y el backend sigue con el
  código anterior; si falla después, vuelve al commit anterior a mano (ver `docs/DEPLOY_CHECKLIST.md`).
- **Notificaciones por correo:** requiere configurar SMTP en Jenkins. Por ahora el resultado se ve en la interfaz.
- **frontpage (landing):** no está en `deploy-all.sh`, así que tampoco aquí.
