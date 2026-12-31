import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { LiveGateway } from './live.gateway.js';
import { LiveHandler } from './live.handler.js';

@Module({
  imports: [OrdersModule],
  providers: [LiveGateway, LiveHandler],
})
export class LiveModule {}
