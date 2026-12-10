import { defineConfig } from "vitest/config";

// Suite sin base de datos: los modelos se sustituyen por dobles y los pools de
// mysql2 son perezosos, así que ningún test abre una conexión. La verificación
// contra MySQL y SISCAMP reales vive en tests/pagos-sql.test.js, que sólo corre
// con PITAR_DB_E2E=1 y se salta en el CI (que no tiene servicio de MySQL).
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.js"],
    setupFiles: ["./tests/setup.js"],
    restoreMocks: true,
  },
});
