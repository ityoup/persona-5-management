-- Esquema de Red Confidant (tareas, hábitos y recompensas)
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS ajustes (
  clave VARCHAR(32) PRIMARY KEY,
  valor VARCHAR(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS areas (
  id      VARCHAR(32) PRIMARY KEY,
  nombre  VARCHAR(60) NOT NULL,
  arcano  VARCHAR(60) NOT NULL,
  nivel   TINYINT UNSIGNED NOT NULL DEFAULT 1,
  xp      INT UNSIGNED NOT NULL DEFAULT 0,
  orden   INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS habitos (
  id       VARCHAR(32) PRIMARY KEY,
  titulo   VARCHAR(120) NOT NULL,
  area_id  VARCHAR(32) NOT NULL,
  dias     VARCHAR(20) NOT NULL COMMENT 'Días de la semana, 0=lunes … 6=domingo, separados por coma',
  xp       SMALLINT UNSIGNED NOT NULL,
  desde    DATE NOT NULL,
  pk_fecha DATE NULL COMMENT 'Último día en que se otorgó el punto por completar',
  orden    INT NOT NULL DEFAULT 0,
  tududi_uid VARCHAR(32) NULL COMMENT 'uid del hábito en Tududi',
  td_sig     VARCHAR(200) NULL COMMENT 'Título en la última sincronización',
  td_hechos  TEXT NULL COMMENT 'JSON {fecha: id del completado en Tududi} ya sincronizados',
  CONSTRAINT fk_hab_area FOREIGN KEY (area_id) REFERENCES areas(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS habito_hechos (
  habito_id VARCHAR(32) NOT NULL,
  fecha     DATE NOT NULL,
  xp        SMALLINT UNSIGNED NOT NULL COMMENT 'XP ganada ese día (incluye bonus de racha)',
  PRIMARY KEY (habito_id, fecha),
  CONSTRAINT fk_hecho_hab FOREIGN KEY (habito_id) REFERENCES habitos(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tareas (
  id       VARCHAR(32) PRIMARY KEY,
  titulo   VARCHAR(120) NOT NULL,
  area_id  VARCHAR(32) NOT NULL,
  fecha    DATE NULL COMMENT 'Fecha límite',
  xp       SMALLINT UNSIGNED NOT NULL,
  hecha    DATE NULL COMMENT 'Día en que se completó',
  xpg      SMALLINT UNSIGNED NULL COMMENT 'XP otorgada al completarla',
  pt       TINYINT(1) NOT NULL DEFAULT 0,
  creada   BIGINT NULL,
  orden    INT NOT NULL DEFAULT 0,
  tududi_uid VARCHAR(32) NULL COMMENT 'uid de la tarea en Tududi si viene de allá',
  td_hecha   TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Último estado completado sincronizado con Tududi',
  td_sig     VARCHAR(200) NULL COMMENT 'Título|fecha en la última sincronización (para detectar quién editó)',
  padre_id   VARCHAR(32) NULL COMMENT 'Tarea padre si es una subtarea',
  INDEX ix_tududi (tududi_uid),
  CONSTRAINT fk_tarea_area FOREIGN KEY (area_id) REFERENCES areas(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS recompensas (
  id          VARCHAR(32) PRIMARY KEY,
  titulo      VARCHAR(120) NOT NULL,
  descripcion VARCHAR(300) NULL,
  costo       SMALLINT UNSIGNED NOT NULL,
  estado      ENUM('pendiente','canjeada') NOT NULL DEFAULT 'pendiente',
  creada      BIGINT NULL,
  fecha_canje BIGINT NULL,
  orden       INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS registro (
  id      INT AUTO_INCREMENT PRIMARY KEY,
  tipo    VARCHAR(16) NOT NULL,
  nombre  VARCHAR(120) NULL,
  nivel   TINYINT UNSIGNED NULL,
  puntos  SMALLINT UNSIGNED NULL,
  titulo  VARCHAR(120) NULL,
  t       BIGINT NOT NULL
);

-- Elementos vinculados con Tududi que se borraron en la app y falta borrar allá
CREATE TABLE IF NOT EXISTS tududi_borrar (
  tipo   VARCHAR(8) NOT NULL COMMENT 'task | habit',
  uid    VARCHAR(32) NOT NULL,
  creado TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tipo, uid)
);
