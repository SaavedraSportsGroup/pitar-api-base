import { defineConfig } from "vitest/config";

// Suite sin base de datos: los modelos se sustituyen por dobles y los pools de
// mysql2 son perezosos, así que ningún test abre una conexión. La verificación
// contra MySQL y SISCAMP reales sigue siendo un E2E aparte.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.js"],
    setupFiles: ["./tests/setup.js"],
    restoreMocks: true,
  },
});
