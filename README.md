# Backend - Cambios Los Chamos

API RESTful para el sistema de gestión de remesas y cambios de divisas "Cambios Los Chamos". Construido con Node.js, Express y TypeScript.

## 🛠 Tecnologías Principales

- **Runtime:** Node.js
- **Framework:** Express
- **Lenguaje:** TypeScript
- **Base de Datos:** PostgreSQL
- **ORM:** MikroORM
- **Validación:** Zod
- **Autenticación:** JWT + Firebase Admin
- **Almacenamiento:** MinIO / S3
- **Emails:** Resend
- **Logging:** Pino
- **Testing de Carga:** Artillery

## 🚀 Requisitos Previos

- Node.js (v18 o superior recomendado)
- PostgreSQL
- MinIO (o credenciales de S3 compatible)
- Redis (adaptador de Socket.IO para varios procesos)

## 📦 Instalación

1.  Clonar el repositorio y navegar a la carpeta `backend`.
2.  Instalar dependencias:
    ```bash
    npm install
    ```
3.  Configurar las variables de entorno:
    - Copiar `.env.example` a `.env` y llenar los valores requeridos (Base de datos, JWT secret, Firebase, etc.).

## 🏃‍♂️ Ejecución

### Desarrollo
Para levantar el servidor en modo desarrollo con recarga automática:
```bash
npm run dev
```

### Producción
Para compilar y correr en producción:
```bash
npm run build
npm start
```

## 🗄 Scripts de Base de Datos

El proyecto utiliza **MikroORM** para la gestión de la base de datos.

- **Migraciones:**
    - Crear migración: `npm run migration:create`
    - Ejecutar migraciones: `npm run migration:up`
    - Revertir migración: `npm run migration:down`

- **Seeders (Datos de Prueba):**
    - Ejecutar seeders: `npm run seed`

- **Reinicio Completo (Peligroso):**
    - Borra la BD, corre migraciones y seeds: `npm run db:fresh`

## 👤 Gestión de Usuarios

- **Crear Superadmin:**
    ```bash
    npm run create:superadmin
    ```

## 🧪 Calidad de Código

- **Linting:** `npm run lint`
- **Formateo:** `npm run format`
- **Chequeo de Tipos:** `npm run ts-check`

## ✅ Pruebas

Pruebas de integración contra una base PostgreSQL aparte (`cambios_los_chamos_test`, nunca la de desarrollo):

- Ejecutar toda la suite: `npm test` (tarda varios minutos). Filtrar por archivo: `npm test giro.create`
- Verificar tipos de `src/` y `tests/`: `npm run test:check`

Más detalles en `tests/README.md`.

## 💳 Módulo de cobranzas

Gestión de clientes, préstamos, cuotas, pagos y mora (solo para `SUPER_ADMIN`). Para cargar datos de ejemplo
(clientes y préstamos ficticios) en una base local:

```bash
npm run seed:cobranzas
```

Solo son datos de ejemplo: **no usar en producción**.

## 🔌 Redis

Redis se usa para el adaptador de Socket.IO, de modo que los eventos en tiempo real funcionen con varios
procesos de PM2. Configurar `REDIS_URL` (por defecto `redis://localhost:6379`).
