export type UserRole =
  | 'super_admin'
  | 'country_manager'
  | 'store_manager'
  | 'store_staff'
  | 'finance'
  | 'tailor'
  | 'customer';

export interface JwtPayload {
  sub: string; // userId
  companyId: string;
  countryIds: string[];
  storeIds: string[];
  roles: UserRole[];
  type?: 'access' | 'refresh' | 'guest';
}

export interface ScopeContext {
  userId: string;
  companyId: string;
  countryIds: string[];
  storeIds: string[];
  roles: UserRole[];
}
