// Rutas de catálogo: categorías, proveedores y productos.

import express from 'express';
import {
  bindInOutNum,
  bindNum,
  bindStr,
  queryOne,
  queryRows,
  withConnection,
} from '../db.js';
import {
  HttpError,
  MAX_ENTERO,
  MAX_ID,
  optionalInt,
  optionalNumber,
  optionalQueryInt,
  optionalQueryString,
  optionalString,
  parseFiltroActivo,
  parseId,
  requiredBoolean,
  requiredInt,
  requiredNumber,
  requiredString,
  requireBody,
} from '../validators.js';

const SELECT_PRODUCTO = `
  SELECT id_producto, sku, nombre, descripcion, id_categoria, categoria, id_proveedor, proveedor,
         precio_compra, precio_venta, stock_actual, stock_reservado, stock_disponible,
         stock_minimo, stock_maximo, activo, bajo_stock
    FROM v_productos`;

export function mapProducto(fila) {
  if (!fila) return fila;
  return {
    ...fila,
    id_producto: Number(fila.id_producto),
    id_categoria: Number(fila.id_categoria),
    id_proveedor: fila.id_proveedor === null || fila.id_proveedor === undefined ? null : Number(fila.id_proveedor),
    precio_compra: Number(fila.precio_compra),
    precio_venta: Number(fila.precio_venta),
    stock_actual: Number(fila.stock_actual),
    stock_reservado: Number(fila.stock_reservado),
    stock_disponible: Number(fila.stock_disponible),
    stock_minimo: Number(fila.stock_minimo),
    stock_maximo: fila.stock_maximo === null || fila.stock_maximo === undefined ? null : Number(fila.stock_maximo),
    activo: fila.activo === 'S',
    bajo_stock: Number(fila.bajo_stock) === 1,
  };
}

async function leerProducto(conn, idProducto) {
  const fila = await queryOne(conn, `${SELECT_PRODUCTO} WHERE id_producto = :id`, { id: bindNum(idProducto) });
  return fila ? mapProducto(fila) : null;
}

function validarBodyProducto(body) {
  const b = requireBody(body);
  const provCrudo = b.id_proveedor;
  const sinProveedor = provCrudo === undefined || provCrudo === null || provCrudo === '' || provCrudo === 0 || provCrudo === '0';
  const datos = {
    sku: requiredString(b.sku, 'sku', { max: 30 }),
    nombre: requiredString(b.nombre, 'nombre', { max: 120 }),
    descripcion: optionalString(b.descripcion, 'descripcion', { max: 400 }),
    id_categoria: requiredInt(b.id_categoria, 'id_categoria', { min: 1, max: MAX_ID }),
    id_proveedor: sinProveedor ? null : parseId(provCrudo, 'id_proveedor'),
    precio_compra: requiredNumber(b.precio_compra, 'precio_compra', { min: 0 }),
    precio_venta: requiredNumber(b.precio_venta, 'precio_venta', { min: 0 }),
    stock_minimo: optionalInt(b.stock_minimo, 'stock_minimo', { porDefecto: 0, min: 0, max: MAX_ENTERO }),
    stock_maximo: optionalInt(b.stock_maximo, 'stock_maximo', { porDefecto: null, min: 0, max: MAX_ENTERO }),
  };
  if (datos.stock_maximo !== null && datos.stock_maximo < datos.stock_minimo) {
    throw new HttpError(400, 'El stock máximo debe ser mayor o igual al stock mínimo');
  }
  return datos;
}

async function guardarProducto(conn, idProducto, datos) {
  const resultado = await conn.execute(
    `BEGIN
       pkg_inventario.sp_guardar_producto(
         p_id_producto   => :id,
         p_sku           => :sku,
         p_nombre        => :nombre,
         p_descripcion   => :descripcion,
         p_id_categoria  => :id_categoria,
         p_id_proveedor  => :id_proveedor,
         p_precio_compra => :precio_compra,
         p_precio_venta  => :precio_venta,
         p_stock_minimo  => :stock_minimo,
         p_stock_maximo  => :stock_maximo,
         p_activo        => :activo);
     END;`,
    {
      id: bindInOutNum(idProducto),
      sku: bindStr(datos.sku),
      nombre: bindStr(datos.nombre),
      descripcion: bindStr(datos.descripcion),
      id_categoria: bindNum(datos.id_categoria),
      id_proveedor: bindNum(datos.id_proveedor),
      precio_compra: bindNum(datos.precio_compra),
      precio_venta: bindNum(datos.precio_venta),
      stock_minimo: bindNum(datos.stock_minimo),
      stock_maximo: bindNum(datos.stock_maximo),
      activo: bindStr(null),
    }
  );
  return Number(resultado.outBinds.id);
}

export default function crearCatalogoRouter() {
  const router = express.Router();

  // GET /api/categorias
  router.get('/categorias', async (req, res) => {
    const filas = await withConnection((conn) =>
      queryRows(
        conn,
        `SELECT id_categoria, nombre, descripcion FROM categorias ORDER BY nombre ASC, id_categoria ASC`
      )
    );
    res.json(
      filas.map((f) => ({
        id_categoria: Number(f.id_categoria),
        nombre: f.nombre,
        descripcion: f.descripcion,
      }))
    );
  });

  // GET /api/proveedores
  router.get('/proveedores', async (req, res) => {
    const filas = await withConnection((conn) =>
      queryRows(
        conn,
        `SELECT id_proveedor, nombre, contacto, telefono, email, activo
           FROM proveedores
          ORDER BY nombre ASC, id_proveedor ASC`
      )
    );
    res.json(
      filas.map((f) => ({
        ...f,
        id_proveedor: Number(f.id_proveedor),
        activo: f.activo === 'S',
      }))
    );
  });

  // GET /api/productos?q=&id_categoria=&bajo_stock=1&activo=S
  router.get('/productos', async (req, res) => {
    const q = optionalQueryString(req.query.q, 'q', { max: 100 });
    const idCategoria = optionalQueryInt(req.query.id_categoria, 'id_categoria', { min: 1, max: MAX_ID });
    const activo = parseFiltroActivo(req.query.activo, 'S');

    let soloBajo = false;
    const bajoCrudo = req.query.bajo_stock;
    if (bajoCrudo !== undefined && String(bajoCrudo).trim() !== '') {
      const texto = String(bajoCrudo).trim().toLowerCase();
      if (['1', 'true', 'si', 'sí'].includes(texto)) soloBajo = true;
      else if (['0', 'false', 'no'].includes(texto)) soloBajo = false;
      else throw new HttpError(400, 'El filtro bajo_stock debe ser 1 o 0');
    }

    const condiciones = [];
    const binds = {};
    if (activo !== 'TODOS') {
      condiciones.push('activo = :activo');
      binds.activo = bindStr(activo);
    }
    if (q) {
      condiciones.push('(LOWER(sku) LIKE :q OR LOWER(nombre) LIKE :q)');
      binds.q = bindStr(`%${q.toLowerCase()}%`);
    }
    if (idCategoria !== null) {
      condiciones.push('id_categoria = :id_categoria');
      binds.id_categoria = bindNum(idCategoria);
    }
    if (soloBajo) condiciones.push('bajo_stock = 1');

    const where = condiciones.length ? ` WHERE ${condiciones.join(' AND ')}` : '';
    const filas = await withConnection((conn) =>
      queryRows(conn, `${SELECT_PRODUCTO}${where} ORDER BY nombre ASC, id_producto ASC`, binds)
    );
    res.json(filas.map(mapProducto));
  });

  // POST /api/productos
  router.post('/productos', async (req, res) => {
    const datos = validarBodyProducto(req.body);
    const producto = await withConnection(async (conn) => {
      const id = await guardarProducto(conn, null, datos);
      const creado = await leerProducto(conn, id);
      if (!creado) throw new Error('No se pudo releer el producto recién creado');
      return creado;
    });
    res.status(201).json(producto);
  });

  // PUT /api/productos/:id
  router.put('/productos/:id', async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const datos = validarBodyProducto(req.body);
    const producto = await withConnection(async (conn) => {
      const idGuardado = await guardarProducto(conn, id, datos);
      const actualizado = await leerProducto(conn, idGuardado);
      if (!actualizado) throw new HttpError(404, 'Producto no encontrado');
      return actualizado;
    });
    res.json(producto);
  });

  // PUT /api/productos/:id/estado  body { activo: boolean }
  router.put('/productos/:id/estado', async (req, res) => {
    const id = parseId(req.params.id, 'id');
    const body = requireBody(req.body);
    const activo = requiredBoolean(body.activo, 'activo');
    const producto = await withConnection(async (conn) => {
      await conn.execute(
        `BEGIN pkg_inventario.sp_cambiar_estado_producto(p_id_producto => :id, p_activo => :activo); END;`,
        { id: bindNum(id), activo: bindStr(activo ? 'S' : 'N') }
      );
      const actualizado = await leerProducto(conn, id);
      if (!actualizado) throw new HttpError(404, 'Producto no encontrado');
      return actualizado;
    });
    res.json(producto);
  });

  return router;
}
