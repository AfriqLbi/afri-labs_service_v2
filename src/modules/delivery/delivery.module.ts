import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { BullModule } from "@nestjs/bullmq";

import {
  DeliveryMethod,
  DeliveryMethodSchema,
} from "./schemas/delivery-method.schema";
import {
  DeliveryZone,
  DeliveryZoneSchema,
} from "./schemas/delivery-zone.schema";
import { Shipment, ShipmentSchema } from "./schemas/shipment.schema";
import { Order, OrderSchema } from "../orders/schemas/order.schema";
import { User, UserSchema } from "../auth/schemas/user.schema";
import { Cart, CartSchema } from "../cart/schemas/cart.schema";
import { Variant, VariantSchema } from "../catalogue/schemas/variant.schema";
import { DeliveryController } from "./delivery.controller";
import { ShipmentController } from "./shipment.controller";
import { ShippingEstimateController } from "./shipping-estimate.controller";
import { DeliveryService } from "./delivery.service";
import { ShipmentService } from "./shipment.service";
import { AddressValidatorService } from "./address-validator.service";
import { QUEUE_NAMES } from "../../core/queues/queue-names";

/**
 * DeliveryModule
 *
 * Owns the `delivery_methods`, `delivery_zones`, and `shipments` MongoDB
 * collections.
 *
 * Phase 2 responsibilities (design.md § DeliveryModule):
 *   - DeliveryMethod CRUD and zone management (Requirements 6.1, 6.2, 6.6, 6.7)
 *   - Fee calculation via the zone-matching algorithm (Requirements 6.3, 6.4, 6.5)
 *   - Country-manager scope guard on create/update (Requirement 6.6)
 *   - Shipment creation with Order state transition (Requirements 7.1, 7.2)
 *
 * No DELETE endpoints are registered for either collection — HTTP 405 is
 * returned for any DELETE attempt (Requirements 6.7, 7.5).
 *
 * DeliveryService is exported so OrdersModule and CheckoutService can call
 * calculateFee() during the checkout flow.
 *
 * ShipmentService is exported so other modules (e.g. DeliveryController,
 * future POS or returns flows) can call createShipment() / updateStatus().
 *
 * Order schema is registered read-only here for ShipmentService to verify
 * Order.status and perform the packed → shipped transition within a
 * MongoDB session transaction (Requirement 7.2).
 *
 * The `notifications` BullMQ queue is registered here so ShipmentService
 * can enqueue `shipment_created` notification jobs (Requirement 12.5).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DeliveryMethod.name, schema: DeliveryMethodSchema },
      { name: DeliveryZone.name, schema: DeliveryZoneSchema },
      { name: Shipment.name, schema: ShipmentSchema },
      // Read-only cross-module token: ShipmentService reads and transitions
      // Order documents within its transaction (Requirement 7.2).
      { name: Order.name, schema: OrderSchema },
      // Read-only cross-module token for recipient email resolution in the
      // shipment_created / shipment_delivered notification enqueues
      // (Requirements 12.5, 12.6).
      { name: User.name, schema: UserSchema },
      // Read-only cross-module tokens for the public shipping-estimate
      // endpoint: server-side cart weight resolution (Cart items → Variant
      // weightGrams) so estimates don't depend on client cart metadata.
      { name: Cart.name, schema: CartSchema },
      { name: Variant.name, schema: VariantSchema },
    ]),
    // notifications queue for shipment_created / gift notification enqueuing
    // (Requirements 12.5, 12.9). The queue's processor lives in
    // NotificationsModule; we only enqueue here.
    BullModule.registerQueue({ name: QUEUE_NAMES.NOTIFICATIONS }),
  ],
  controllers: [
    DeliveryController,
    ShipmentController,
    ShippingEstimateController,
  ],
  providers: [DeliveryService, ShipmentService, AddressValidatorService],
  exports: [DeliveryService, ShipmentService, AddressValidatorService],
})
export class DeliveryModule {}
