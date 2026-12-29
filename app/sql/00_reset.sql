-- =====================================================================
-- 00_reset.sql
-- Elimina todos los objetos de la aplicacion en el esquema actual.
-- Funciona tanto con el esquema vacio como con objetos de versiones
-- anteriores. Usa ALL_OBJECTS con CURRENT_SCHEMA para soportar que la
-- sesion sea SYSDBA con ALTER SESSION SET CURRENT_SCHEMA=PRACTICAS.
-- =====================================================================

DECLARE
  v_owner VARCHAR2(128) := SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA');

  PROCEDURE pr_drop_tipo(p_tipo IN VARCHAR2) IS
  BEGIN
    FOR r IN (
      SELECT object_name, object_type
        FROM all_objects
       WHERE owner = v_owner
         AND object_type = p_tipo
       ORDER BY object_name
    ) LOOP
      BEGIN
        IF r.object_type = 'TABLE' THEN
          EXECUTE IMMEDIATE 'DROP TABLE "' || v_owner || '"."' || r.object_name || '" CASCADE CONSTRAINTS PURGE';
        ELSE
          EXECUTE IMMEDIATE 'DROP ' || r.object_type || ' "' || v_owner || '"."' || r.object_name || '"';
        END IF;
      EXCEPTION
        WHEN OTHERS THEN
          IF SQLCODE NOT IN (-4043, -4080, -942, -2289) THEN
            RAISE;
          END IF;
      END;
    END LOOP;
  END pr_drop_tipo;

BEGIN
  IF v_owner IS NULL THEN
    v_owner := USER;
  END IF;

  -- Paquetes: primero los cuerpos para no dejar cuerpos huerfanos
  pr_drop_tipo('PACKAGE BODY');
  pr_drop_tipo('PACKAGE');
  -- Procedimientos y funciones sueltos
  pr_drop_tipo('PROCEDURE');
  pr_drop_tipo('FUNCTION');
  -- Vistas (antes que las tablas de las que dependen)
  pr_drop_tipo('VIEW');
  -- Tablas: indices, constraints y triggers propios caen con ellas
  pr_drop_tipo('TABLE');
  -- Secuencias
  pr_drop_tipo('SEQUENCE');
END;
/

PURGE RECYCLEBIN;
