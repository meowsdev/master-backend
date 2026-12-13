import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { AppModule } from './app.module';
import { Logger, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { getFrontendOrigins } from './modules/auth/auth.config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { RedisIoAdapter } from './redis/redis-io.adapter';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Cross-origin-resource-policy must allow the web app (another origin) to show uploaded images.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

  /*
   * gzip on the JSON going out. The order lists are the big ones (every order with 14 relations each), and
   * they compress by roughly 70-80%, which is the cheapest speed-up available on a slow mobile connection.
   *
   * threshold: small answers are left alone, where compressing costs more than it saves.
   * The filter honours `x-no-compression`, and never touches an already-encoded body, so uploaded images
   * served from /uploads are passed through as they are.
   * Set COMPRESSION=false to turn it off without a code change.
   */
  if (process.env.COMPRESSION !== 'false') {
    app.use(
      compression({
        threshold: Number(process.env.COMPRESSION_THRESHOLD ?? 1024),
        filter: (req, res) => {
          if (req.headers['x-no-compression']) return false;
          return compression.filter(req, res);
        },
      }),
    );
  }
  app.useStaticAssets(join(process.cwd(), 'uploads'), { prefix: '/uploads' });

  app.use(cookieParser());

  // Credentialed CORS cannot use a wildcard. When FRONTEND_ORIGINS is unset
  // (local dev) the request origin is reflected instead.
  const frontendOrigins = getFrontendOrigins();
  app.enableCors({
    origin: frontendOrigins.length > 0 ? frontendOrigins : true,
    credentials: true,
  });

  // The OTP now reaches people only by SMS: the old test switch that sent the code to the browser was removed
  // (owner decision, 2026-12-05). Say so if a server still has it set, so nobody expects auto-fill.
  if (process.env.OTP_EXPOSE_CODE === 'true') {
    logger.warn(
      'OTP_EXPOSE_CODE is set but no longer does anything: login codes are sent only by SMS.',
    );
  }

  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  /*
   * Building the document walks every decorator on all 57 controllers and keeps the result in memory
   * for the life of the process, next to swagger-ui. The switch defaults to ON, so this server behaves
   * exactly as before; set SWAGGER_ENABLED=false on the production box to get that memory back and
   * start faster. Nothing else changes when it is off: /api/docs simply stops answering.
   */
  if (process.env.SWAGGER_ENABLED !== 'false') {
    const config = new DocumentBuilder()
      .setTitle('Master Backend Api')
      .setDescription('Master Backend Api')
      .setVersion('1.0.0.1')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Enter JWT token',
          in: 'header',
        },
        'JWT-auth',
      )
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const redisIoAdapter = new RedisIoAdapter(app);
  try {
    await redisIoAdapter.connectToRedis();
    app.useWebSocketAdapter(redisIoAdapter);
  } catch (error) {
    logger.warn(
      `Redis Socket.IO adapter disabled: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const port = Number(process.env.PORT ?? 4500);
  await app.listen(port, '0.0.0.0');
  logger.log(`Server running on port ${port}`);
  logger.log(`API:     http://localhost:${port}/api/v1`);
  if (process.env.SWAGGER_ENABLED !== 'false')
    logger.log(`Swagger: http://localhost:${port}/api/docs`);
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error(
    `Application failed to start: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
  process.exit(1);
});
