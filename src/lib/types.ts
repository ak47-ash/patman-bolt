export type ClinicRole = 'clinic_admin' | 'dentist' | 'receptionist';
export type MemberStatus = 'active' | 'invited' | 'suspended';

export interface Clinic {
  id: string;
  name: string;
  slug: string;
  phone: string | null;
  email: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  country: string;
  timezone: string;
  currency: string;
  gstin: string | null;
  invoice_prefix: string | null;
  created_at: string;
  updated_at: string;
}

export interface Profile {
  user_id: string;
  email: string | null;
  full_name: string;
  phone: string | null;
  avatar_url: string | null;
  default_clinic_id: string | null;
}

export interface Membership {
  membershipId: string;
  clinic: Clinic;
  role: ClinicRole;
  status: MemberStatus;
  can_view_clinical: boolean;
  can_override_conflicts: boolean;
}

export interface TeamMember {
  id: string;
  clinic_id: string;
  user_id: string;
  role: ClinicRole;
  status: MemberStatus;
  can_view_clinical: boolean;
  can_override_conflicts: boolean;
  created_at: string;
  profiles: { full_name: string | null; email: string | null } | null;
}

export interface ClinicInvitation {
  id: string;
  clinic_id: string;
  email: string;
  role: ClinicRole;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface Dentist {
  id: string;
  clinic_id: string;
  user_id: string | null;
  full_name: string;
  phone: string | null;
  email: string | null;
  registration_number: string | null;
  specialization: string | null;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditEntry {
  id: number;
  clinic_id: string | null;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}
