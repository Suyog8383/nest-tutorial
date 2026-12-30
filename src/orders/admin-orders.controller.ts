import { Controller, Get, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { pageOf } from '../common/page.js';
import type { Page } from '../common/page.js';
import { OrderPolicy } from './order.policy.js';
import { adminOrderSchema, listAllOrdersSchema } from './orders.schemas.js';
import type { AdminOrder, ListAllOrders } from './orders.schemas.js';
import { OrdersService } from './orders.service.js';

@ApiBearerAuth()
@Can(OrderPolicy, 'manageAll')
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @ApiOkResponse({ standardSchema: pageOf(adminOrderSchema) })
  @Get()
  list(
    @Query({ schema: listAllOrdersSchema }) query: ListAllOrders,
  ): Promise<Page<AdminOrder>> {
    return this.orders.listForAdmin(query);
  }
}
