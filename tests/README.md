# Tests

Integration tests for the money flows. They run the real services against a real PostgreSQL database
(`cambios_los_chamos_test`), because the bugs that matter here live in transactions and balances.

```bash
npm test                  # every test file
npm test giro.create      # only files whose path contains "giro.create"
npm run test:check        # type-checks src/ and tests/ (the runner itself does not type-check)
```

## How it works

- `tests/run.js` runs Node's built-in test runner through `ts-node`, the same runtime as the app, one
  file at a time (the files share one database).
- `tests/helpers/env.ts` points the app at `cambios_los_chamos_test` (override with `TEST_DB_NAME`) and turns
  off Sentry. `tests/helpers/db.ts` creates that database if it is missing, rebuilds its schema from the
  entities, and **refuses to run if the database name does not end in `_test`**.
- Every test starts from empty tables. `dbTest()` runs a test inside a MikroORM request context, like one HTTP
  request would; use `inContext()` to simulate several concurrent requests.
- `tests/helpers/factories.ts` builds users, minoristas, transferencistas, banks, accounts and rates.
- External services are mocked in the test files (for example WhatsApp), never called.

## Known bugs are recorded as `todo`

A test marked `{ todo: '...' }` asserts the **correct** behavior and currently fails because of a bug listed in
the improvement report. It does not break the run; when the bug is fixed the test starts passing and the
`todo` option should be removed.

## What is covered

- `autenticacion.test.ts`: login, tokens de sesión y `GET /user/me`, cambio y recuperación de contraseña, y
  creación de usuarios.
- `cierres-mensuales.test.ts`: la cuenta de cada mes, detección de descuadres, cierre en orden y una sola vez, bloqueo
  de los movimientos de un mes cerrado y permisos.
- `cobranzas.test.ts`: cálculo de cuotas y fechas, préstamos, pagos y cronograma, mora ("Por cobrar"), edición y
  anulación de préstamos, y clientes.
- `cobranzas.seed.test.ts`: el seeder de datos de ejemplo de cobranzas (volumen, mora, pagos históricos,
  idempotencia y error sin superadmin).
- `giro.creacion.test.ts`: `POST /giro/create` por HTTP (bolívares según la moneda, tasa aplicada, ganancia,
  permisos y validaciones), pago móvil y recarga.
- `giro.create.test.ts`: crear giro a nivel de servicio: saldo del minorista, crédito insuficiente, ganancia y
  asignación por turnos.
- `giro.lifecycle.test.ts`: ejecutar, devolver, editar (reenviar), cancelar y acciones simultáneas, con los
  saldos resultantes del minorista y de las cuentas bancarias.
- `giro.permissions.test.ts`: quién puede leer, editar, ejecutar, devolver, cancelar y reasignar giros, y quién
  puede leer datos de minoristas.
- `insecureDefaults.test.ts`: el aviso en producción cuando se usan valores por defecto inseguros (sin imprimir
  valores).
- `notificaciones.test.ts`: limpieza de tokens FCM: solo se borran los tokens que Firebase declara inválidos o no
  registrados, no los fallos pasajeros ni los de otro usuario.
- `rendimiento-avisos.test.ts`: crear o devolver un giro no espera a Firebase ni depende de que responda, límite de
  tokens por envío y limpieza de tokens antiguos al registrar un dispositivo.
- `reglas-credito.test.ts`: las reglas del crédito del minorista: el giro descuenta y suma el 5%, un giro no puede
  superar disponible + saldo a favor (también en pago móvil y recarga), el saldo a favor se gasta primero, un
  abono mayor a la deuda deja saldo a favor, cancelar devuelve todo, nunca hay deuda y saldo a favor a la vez
  (con un giro y un pago simultáneos y una secuencia al azar con semilla fija).
- `saldos-minorista.test.ts`: recargas y ajustes, pago de deuda, cupo de crédito y libro de movimientos.
- `sugerencias.test.ts`: guardado, lista y búsqueda de sugerencias de beneficiarios por usuario, API, guardado al
  crear el giro y registro de auditoría.
- `transferencistas.test.ts`: siempre al menos un transferencista disponible, reasignación de giros, rehabilitar
  transferencistas y giros en procesamiento.
