import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from './common/config/config.module';
import { AppLoggerModule } from './common/logger/app-logger.module';
import { SchoolIpCacheModule } from './common/guards/school-ip-cache.module';
import { UserOrIpThrottlerGuard } from './common/guards/user-or-ip-throttler.guard';
import { PrismaModule } from './common/prisma/prisma.module';
import { EloModule } from './elo/elo.module';
import { GameModule } from './game/game.module';
import { AuthModule } from './auth/auth.module';
import { UserModule } from './user/user.module';
import { LobbyModule } from './lobby/lobby.module';
import { AdminModule } from './admin/admin.module';
import { TournamentModule } from './tournament/tournament.module';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';

@Module({
  imports: [
    ConfigModule,
    AppLoggerModule,
    SchoolIpCacheModule,
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 600,
      },
    ]),
    PrismaModule,
    EloModule,
    GameModule,
    AuthModule,
    UserModule,
    LobbyModule,
    AdminModule,
    TournamentModule,
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'public'),
      exclude: ['/api/(.*)', '/socket.io/(.*)'],
    }),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: UserOrIpThrottlerGuard,
    },
  ],
})
export class AppModule {}
