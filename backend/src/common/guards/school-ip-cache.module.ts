import { Global, Module } from '@nestjs/common';
import { SchoolIpCacheService } from './school-ip-cache.service';

@Global()
@Module({
  providers: [SchoolIpCacheService],
  exports: [SchoolIpCacheService],
})
export class SchoolIpCacheModule {}
