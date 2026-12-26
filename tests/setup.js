// La app lee el entorno al importarse: se fija acá, antes de cualquier import de
// los tests. NODE_ENV=production evita que app.js levante un listener al
// importarse (sólo lo hace fuera de producción), y el secreto permite firmar
// tokens reales para ejercitar el AuthMiddleware de verdad. Contrapartida
// asumida: las ramas que sólo existen fuera de producción (CORS de desarrollo y
// las cookies no seguras del login) no quedan ejercitadas por esta suite.
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "pitar-test-secret";

// Valores de relleno: config/db.js crea los pools al importarse, pero mysql2 no
// conecta hasta la primera consulta, que en esta suite nunca ocurre.
process.env.DB_PITAR_HOST ??= "127.0.0.1";
process.env.DB_PITAR_USER ??= "test";
process.env.DB_PITAR_PASSWORD ??= "test";
process.env.DB_PITAR_NAME ??= "pitar_test";
process.env.DB_SISCAMP_HOST ??= "127.0.0.1";
process.env.DB_SISCAMP_USER ??= "test";
process.env.DB_SISCAMP_PASSWORD ??= "test";
process.env.DB_SISCAMP_NAME ??= "siscamp_test";

// SMTP apagado por si algún test llegara a mail.js de verdad: getMailConfig lee
// MAIL_HOST/MAIL_USER y con ambos vacíos devuelve null sin intentar enviar.
process.env.MAIL_HOST = "";
process.env.MAIL_USER = "";

// Web Push apagado por defecto: sin las tres variables VAPID, el servicio de
// push no consulta suscripciones ni intenta enviar. Los tests que lo ejercitan
// las definen y restauran por su cuenta.
process.env.VAPID_PUBLIC_KEY = "";
process.env.VAPID_PRIVATE_KEY = "";
process.env.VAPID_SUBJECT = "";
