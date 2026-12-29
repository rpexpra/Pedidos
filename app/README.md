# Inventario & Ventas · Oracle 19c

Aplicación web completa de **inventario y ventas** sobre **Oracle Database 19c** (esquema `PRACTICAS`, PDB `ORCLPDB1`).
Permite administrar productos, clientes, pedidos, pagos, entradas/salidas de inventario y reportes; **todo el ciclo del pedido y del inventario se ejecuta dentro de Oracle con PL/SQL** y queda reflejado en tablas, kardex y vistas.

> Stack: Node.js 26 + Express 5 + `oracledb` 26 (modo *thin*, sin Instant Client) + Oracle 19c. Frontend en un único `public/index.html` autocontenido (CSS y JS inline, sin CDNs).

---

## 1. Arranque rápido (para Roberto)

Requisitos: contenedor Docker `oracle19c` encendido y Node.js instalado (ya lo tienes).

1. **Enciende Oracle** (si no está corriendo):
   ```powershell
   docker start oracle19c
   docker ps --filter name=oracle19c
   ```
2. **Escribe tu password de `PRACTICAS`** en `app\.env`:
   ```powershell
   notepad "C:\Users\Roberto\Documents\deepseek-harness\default-workspace\app\.env"
   ```
   Cambia solo esta línea (deja el resto igual):
   ```
   DB_PASSWORD=tu_password_de_practicas
   ```
   Guarda y cierra. El archivo `.env` no se sube a git.
3. **Inicia la aplicación**: doble clic en `app\iniciar.bat`, o en PowerShell:
   ```powershell
   cd "C:\Users\Roberto\Documents\deepseek-harness\default-workspace\app"
   npm start
   ```
4. Abre **http://localhost:3000** en el navegador.

La base de datos ya viene **desplegada y con datos de ejemplo**. Si quieres volver a empezar de cero, usa la pestaña **Configuración → Restablecer base de datos** (borra todo lo del esquema `PRACTICAS` y vuelve a crear datos de ejemplo).

Para detener el servidor: `Ctrl+C` en la ventana de la consola.

---

## 2. ¿Qué incluye?

| Módulo | Qué hace |
|---|---|
| **Panel** | KPIs (productos activos, valor del inventario, pedidos abiertos, ventas del mes, stock bajo), alertas de stock, pedidos por estado, últimos pedidos y movimientos. |
| **Productos** | Alta/edición, filtros, activar/desactivar, stock actual/reservado/disponible y alerta de bajo stock. |
| **Clientes** | Alta/edición, búsqueda, activar/desactivar (bloqueado si tiene pedidos abiertos). |
| **Pedidos** | Crear pedido, agregar/editar/eliminar líneas, confirmar (reserva stock), registrar pago, enviar (salida de inventario), entregar y cancelar (libera reserva y reembolsa si estaba pagado). |
| **Inventario** | Entradas, salidas y ajustes por producto; kardex completo con trazabilidad (stock anterior → nuevo, costo, usuario, referencia, pedido). |
| **Reportes** | Ventas por producto (unidades, ingresos, costo, utilidad) por rango de fechas; inventario por categoría; pedidos por estado. |
| **Configuración** | Estado de la conexión y del esquema Oracle; inicializar o restablecer la base de datos desde la web. |

---

## 3. Reglas de negocio (implementadas en Oracle)

### Ciclo de vida de un pedido

```
PENDIENTE ──confirmar──▶ CONFIRMADO ──pago──▶ PAGADO ──enviar──▶ ENVIADO ──entregar──▶ ENTREGADO
    │                        │                   │
    └──── cancelar ──────────┴──── cancelar ─────┴──▶ CANCELADO
```

- **PENDIENTE**: se pueden agregar/editar/eliminar líneas. No hay stock reservado.
- **confirmar**: valida stock disponible (`stock_actual - stock_reservado`) de cada producto y aumenta `stock_reservado`. Si no alcanza, error y el pedido queda igual.
- **pago**: registra un pago completo en `PAGOS` (EFECTIVO, TARJETA o TRANSFERENCIA) y pasa a PAGADO.
- **enviar**: descuenta `stock_actual` y `stock_reservado`, y registra una **SALIDA** en el kardex (`INVENTARIO_MOVIMIENTOS`) por cada línea.
- **entregar**: solo desde ENVIADO. Estado final.
- **cancelar**: permitido desde PENDIENTE, CONFIRMADO o PAGADO. Libera `stock_reservado`; si estaba pagado, marca el pago como `REEMBOLSADO`. No se puede cancelar ENVIADO/ENTREGADO.
- El impuesto es **IVA 16%** calculado sobre el subtotal: `total = subtotal + ROUND(subtotal * 0.16, 2)`.

### Inventario

- `PRODUCTOS.stock_actual` es el stock físico; `stock_reservado` son unidades apartadas por pedidos CONFIRMADO/PAGADO; `stock_disponible = stock_actual - stock_reservado`.
- **Solo los paquetes PL/SQL modifican el stock** (la app nunca hace `UPDATE` directo de stock). Cada cambio físico genera un movimiento en el kardex.
- **ENTRADA**: suma stock (costo unitario opcional; si se omite usa el precio de compra).
- **SALIDA**: resta stock solo si hay disponible suficiente (no puede tocar lo reservado).
- **AJUSTE**: fija el stock a un valor; no permite dejarlo por debajo de lo reservado ni registrar un ajuste sin cambio.
- Restricciones en BD: `stock_actual >= 0`, `stock_reservado >= 0`, `stock_reservado <= stock_actual`.

### Integridad

- Paquetes `PKG_INVENTARIO`, `PKG_PEDIDOS`, `PKG_REPORTES` con excepciones de negocio (`ORA-20xxx` con mensajes en español).
- Bloqueos `SELECT ... FOR UPDATE` en pedidos y productos (productos siempre en orden de ID para evitar deadlocks).
- Control de transacciones en la aplicación: una operación = una transacción (commit si todo va bien, rollback si hay error).
- Claves foráneas, `CHECK`, `UNIQUE`, índices y secuencias en todas las tablas.
- Vistas para consultas de lectura: `V_PRODUCTOS`, `V_KARDEX`, `V_PEDIDOS_RESUMEN`, `V_VENTAS_POR_PRODUCTO`, `V_INVENTARIO_POR_CATEGORIA`, `V_PEDIDOS_POR_ESTADO`.

---

## 4. Estructura del proyecto

```
app/
├─ server.js                 Arranque HTTP (Express + pool Oracle)
├─ .env                      Configuración local (NO se sube a git)
├─ .env.example              Plantilla de configuración
├─ iniciar.bat               Arranque con doble clic en Windows
├─ src/
│  ├─ config.js              Lectura/validación de variables de entorno
│  ├─ db.js                  Pool oracledb thin, transacciones, helpers
│  ├─ sqlRunner.js           Ejecuta scripts .sql (SQL + bloques PL/SQL)
│  ├─ deploy.js              Estado del esquema y despliegue de scripts
│  ├─ validators.js          Validación de entrada y HttpError
│  ├─ app.js                 App Express (rutas, headers, errores)
│  └─ routes/                admin, dashboard, catálogo, clientes, pedidos, inventario, reportes
├─ sql/
│  ├─ 00_reset.sql           Borra todos los objetos de la app en el esquema
│  ├─ 01_esquema.sql         Tablas, constraints, índices, secuencias
│  ├─ 02_plsql.sql           Paquetes PL/SQL (lógica de negocio)
│  ├─ 03_vistas.sql          Vistas de consulta/reportes
│  └─ 04_datos.sql           Datos de ejemplo (creados con los paquetes)
├─ scripts/db-init.mjs       CLI: npm run db:init / npm run db:reset
├─ tests/                    Pruebas unitarias y de integración (node:test)
└─ public/index.html         SPA completa autocontenida
```

Los scripts viejos de práctica (`oracle/01-inventario-ventas.sql`) se movieron a `oracle/legacy-practica-1/` para evitar que sobrescriban el sistema nuevo si se ejecutan por error. La app actual vive en `app/`.

---

## 5. Base de datos: scripts y despliegue manual

Orden de ejecución (como `PRACTICAS` en SQL Developer, botón **F5** = Run Script):

1. `sql/00_reset.sql` — **solo si quieres borrar todo** y empezar de cero.
2. `sql/01_esquema.sql`
3. `sql/02_plsql.sql`
4. `sql/03_vistas.sql`
5. `sql/04_datos.sql`

> ⚠️ `00_reset.sql` elimina **todos** los objetos de tu esquema (tablas, vistas, paquetes, secuencias). Úsalo solo si quieres reiniciar las prácticas.

También puedes hacerlo desde consola (usa las credenciales de `.env`):

```powershell
npm run db:reset   # borra y recrea todo con datos de ejemplo
npm run db:init    # solo crea si el esquema aún no existe
```

### Datos de ejemplo

- 4 categorías, 3 proveedores, 6 clientes, 12 productos.
- 6 pedidos (uno en cada estado: ENTREGADO, ENVIADO, PAGADO, CONFIRMADO, PENDIENTE, CANCELADO).
- 12 entradas iniciales de inventario + 4 salidas por envíos = 16 movimientos de kardex.
- 4 pagos (3 APLICADO + 1 REEMBOLSADO).

---

## 6. API REST (resumen)

Base: `http://localhost:3000/api`. Respuestas JSON en minúsculas y `snake_case`. Errores: `{ "error": "mensaje" }`.

| Método y ruta | Descripción |
|---|---|
| `GET /health` | Estado de la conexión Oracle y del esquema. |
| `GET /admin/estado` | Objetos requeridos, inválidos, conteo de filas. |
| `POST /admin/inicializar` | `{modo:'init'\|'reset', confirmacion:'INICIALIZAR'\|'RESTABLECER'}`. |
| `GET /dashboard` | KPIs, stock bajo, movimientos y pedidos recientes. |
| `GET /categorias`, `GET /proveedores` | Catálogos. |
| `GET/POST /productos`, `PUT /productos/:id`, `PUT /productos/:id/estado` | Productos. |
| `GET/POST /clientes`, `PUT /clientes/:id`, `PUT /clientes/:id/estado` | Clientes. |
| `GET /pedidos`, `GET /pedidos/:id`, `POST /pedidos` | Pedidos y detalle. |
| `POST /pedidos/:id/detalle`, `PUT/DELETE /pedidos/:id/detalle/:id_detalle` | Líneas (solo PENDIENTE). |
| `POST /pedidos/:id/confirmar` \| `/pago` \| `/enviar` \| `/entregar` \| `/cancelar` | Transiciones del pedido. |
| `GET /inventario/movimientos` | Kardex con filtros `producto`, `tipo`, `limite`. |
| `POST /inventario/entradas` \| `/salidas` \| `/ajustes` | Movimientos de inventario. |
| `GET /reportes/ventas-por-producto` | Filtros opcionales `desde`, `hasta` (`YYYY-MM-DD`). |
| `GET /reportes/pedidos-por-estado` | Totales por estado (6 estados siempre). |
| `GET /reportes/inventario-por-categoria` | Inventario valorizado. |

---

## 7. Pruebas

```powershell
npm test
```

- `tests/unit.test.mjs`: parser de scripts SQL/PLSQL y validadores (no necesitan BD).
- `tests/api.test.mjs`: integración real contra Oracle. **Reinicia el esquema**, por eso exige que `DB_USER` termine en `_TEST` (por ejemplo `PRACTICAS_TEST`) y se niega a correr con `PRACTICAS`. Crea un usuario de prueba aparte con permisos `CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE SEQUENCE, CREATE PROCEDURE` y cuota en `USERS`, y ejecuta:
  ```powershell
  $env:DB_USER="PRACTICAS_TEST"; $env:DB_PASSWORD="..."; $env:DB_CONNECT_STRING="localhost:1521/ORCLPDB1"
  npm test
  ```
  Cubre: salud, dashboard, CRUD de productos/clientes, entradas/salidas/ajustes y errores, ciclo completo de pedido, stock insuficiente, cancelaciones con reserva/reembolso, transiciones inválidas, reportes, admin init/reset e invariantes de BD (cuadre de stock con kardex, reservas, totales IVA, pagos y continuidad del kardex).
- Nunca ejecutes las pruebas con `DB_USER=PRACTICAS`: borrarían los datos reales.

---

## 8. Seguridad y buenas prácticas

- **Credenciales** solo en `.env` (ignorado por git); `.env.example` no contiene secretos.
- **Bind variables** en todas las consultas; nunca se concatena input del usuario en SQL.
- Validación de tipos, rangos y longitudes en backend (`validators.js`) y también en PL/SQL.
- Toda la lógica de stock/estados vive en paquetes PL/SQL; la API es una capa fina.
- Transacciones con commit/rollback y liberación de conexiones al pool.
- Frontend escapa todo dato dinámico (`esc()`) para evitar XSS; sin librerías ni CDNs externos.
- Headers de seguridad (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, CSP).
- `POST /api/admin/inicializar` solo ejecuta los scripts fijos del proyecto y se puede deshabilitar con `ALLOW_DB_INIT=false`.
- Logs de error en servidor sin exponer SQL ni stack traces al cliente.

---

## 9. Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| La app dice "Sin conexión con Oracle" | Contenedor apagado o credenciales incorrectas | `docker start oracle19c` y revisa `DB_PASSWORD` en `.env`. Prueba `GET /api/health`. |
| Al iniciar: "Configura DB_PASSWORD..." | `.env` sigue con el placeholder | Edita `.env` con tu password de `PRACTICAS`. |
| `ORA-01017: invalid username/password` | Password incorrecto | Verifica el password de `PRACTICAS` en SQL Developer y cópialo igual en `.env`. |
| `EADDRINUSE` puerto 3000 | Otra app usa el puerto | Cambia `PORT=3001` en `.env` y abre `http://localhost:3001`. |
| No aparecen datos | El esquema está vacío | Pestaña **Configuración → Inicializar base de datos** (o `npm run db:init`). |
| `npm start` falla por `node_modules` | Dependencias no instaladas | `npm install` dentro de `app/`. |
| Quiero borrar y empezar de nuevo | — | **Configuración → Restablecer base de datos** (escribe `RESTABLECER`) o `npm run db:reset`. |

---

## 10. Notas de diseño

- **Oracle 19c**: el proyecto evita triggers (el usuario `PRACTICAS` no tiene `CREATE TRIGGER`); toda la integridad transaccional está en paquetes.
- **Modo thin**: `oracledb` se conecta sin Instant Client (funciona en Windows con Node puro).
- **Reinicio desde la web**: el runner de scripts en Node entiende SQL normal y bloques PL/SQL delimitados por `/`, por lo que los mismos archivos sirven para SQL Developer y para `npm run db:*` / botón de la UI.
- **Idioma**: interfaz, mensajes de error y documentación en español.
