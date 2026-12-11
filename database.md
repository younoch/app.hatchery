# Database

* Engine: PostgreSQL. ORM: Prisma.
* Migrations: `pnpm prisma migrate dev --name <name>` (see `project-commands.md`).
* IDs: every model uses `@default(uuid())`. No `cuid()`.
* This file describes the **target schema**. Fields and models marked **PLANNED** are not in `prisma/schema.prisma` yet; the task numbers are in `progress.md`. Update this file in the same commit as any schema change.
* Behavior rules (tenant isolation, admin rules, permissions) are in `AGENTS.md`, not repeated here.

## Models

### User
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| username | String | yes | - | Unique, stored lowercase, 3–30 chars `a-z 0-9 . _ -`. Login key |
| email | String | yes | - | Unique. Mandatory; not a login key |
| name | String | no | - | Optional display name |
| password | String | yes | - | bcrypt hash |
| emailVerified | Boolean | yes | false | Informational while email is disabled |
| isActive | Boolean | yes | true | false blocks login and refresh |
| mustChangePassword | Boolean | yes | false ||
| isSuperAdmin | Boolean | yes | false | DB-only, not settable via API |
| organizationId | String | no | - | FK to Organization. Null only for the super admin (and legacy signup users) |
| roleId | String | no | - | FK to Role (global). Null for the super admin |
| createdAt | DateTime | yes | now() | |
| updatedAt | DateTime | yes | updatedAt | |

Relations: Role (optional), Organization (optional), EmailVerification[], PasswordResetToken[], RefreshToken[], Reading[].
Unique: `username`, `email`. Index: `[organizationId]`.

### Role (global)
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| name | String | yes | - | Unique: `admin`, `manager`, `staff` (seeded, T9) |
| permissions | String[] | yes | - | Default template of `resource:action` keys. Copied into `OrganizationRole` when an organization is created |

Relations: User[], OrganizationRole[]. Deleting a role that is in use is blocked (Restrict).

### Organization
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| name | String | yes | - | Not unique for now |

Nothing else for now (no timestamps, no other fields). Relations: User[], OrganizationRole[], Tank[].
The "exactly one admin" rule is enforced in the service layer, not by the database.

### OrganizationRole
The permissions a role has inside one organization.
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| organizationId | String | yes | - | FK to Organization |
| roleId | String | yes | - | FK to Role |
| permissions | String[] | yes | - | Org-level keys only. Copied from `Role.permissions` at organization creation, then edited by the org admin. The `admin` row is created with the rest but never read: the `admin` role always gets every org key in the resolver |

Unique: `[organizationId, roleId]`.
A user's effective permissions are the row matching `(user.organizationId, user.roleId)` (the `admin` role is the exception: every org key).

### Tank
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| organizationId | String | yes | - | FK to Organization |
| name | String | yes | - | Trimmed, 1–50 characters. Unique within the organization ignoring case: the service checks case-insensitively, the database index is case-sensitive and only catches a race |
| isActive | Boolean | yes | true | Deactivated, never deleted. Readings of an inactive tank are still accepted |

Unique: `[organizationId, name]` (it also serves lookups by organization, so there is no separate index). The foreign key to Organization is `Restrict`.

### Reading
The author may correct or delete it inside the correction window (T27); every other change is refused.
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | - | Client UUID = primary key = idempotency key |
| tankId | String | yes | - | FK to Tank |
| createdById | String | yes | - | FK to User. From the token only. Required, onDelete Restrict |
| ph | Float | yes | - | |
| temperatureC | Float | yes | - | |
| salinityPpt | Float | yes | - | |
| oxygenMgL | Float | yes | - | |
| note | String | no | - | Trimmed, max 200 chars. An empty note is stored as null |
| recordedAt | DateTime | yes | - | From the client (ISO 8601 with a time zone). Not before 2020-01-01; more than 10 minutes in the future is rejected |
| syncedAt | DateTime | yes | now() | Set by the server only. Never changes: the correction window counts from it |
| updatedAt | DateTime | yes | now() | When the reading was stored, and again on every correction (`max(now, previous + 1 ms)`). The client sends it back as `expectedUpdatedAt`. Rows from before T27 got `syncedAt` |
| updatedById | String | no | - | FK to User, `Restrict`. The author who made the last correction |
| deletedAt | DateTime | no | - | Soft delete. Deleted readings are hidden from every list and from `GET /readings/:id`; the id stays taken |
| deletedById | String | no | - | FK to User, `Restrict` |

Indexes: `[createdById, tankId, recordedAt]` (matches the frontend's local index; serves `GET /readings` with a tank filter) and `[createdById, recordedAt, id]` (serves `GET /readings` without one; read backwards for newest first). `[tankId, recordedAt, id]` serves the organization readings (`GET /readings/organization` and `/latest`, T26).
Value limits (impossible values only) and the future-time limit are validated in the service; see `progress.md` → Readings sync.
Deliberately absent in the pilot: `isLate`, `needsReview` (derive `isLate` from `syncedAt - recordedAt` later). The relations of `Reading` to `User` are named (`ReadingCreatedBy`, `ReadingUpdatedBy`, `ReadingDeletedBy`) because there are three of them.

### ReadingRevision
The values a reading had before a correction or a delete (T27). Written in the same transaction as the change; no endpoint reads it yet.
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | |
| readingId | String | yes | - | FK to Reading, `Restrict` |
| kind | ReadingRevisionKind | yes | - | `correction` or `delete` |
| changedById | String | yes | - | FK to User, `Restrict` |
| changedAt | DateTime | yes | now() | |
| previousUpdatedAt | DateTime | yes | - | The `updatedAt` the reading had before the change |
| previousTankId, previousRecordedAt, previousPh, previousTemperatureC, previousSalinityPpt, previousOxygenMgL | as the Reading fields | yes | - | The values before the change |
| previousNote | String | no | - | |

Index: `[readingId, changedAt]`. A request that changes nothing (the no-op `PATCH`) and a repeated `DELETE` write no row.

### EmailVerification
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| userId | String | yes | - | FK to User, unique (one-to-one) |
| token | String | yes | - | Unique, high-entropy, not hashed |
| status | VerificationStatus | yes | PENDING | PENDING, SENT, VERIFIED, EXPIRED |
| expiresAt | DateTime | yes | - | |
| createdAt | DateTime | yes | now() | |

Dormant while `EMAIL_ENABLED=false`. onDelete Cascade.

### PasswordResetToken
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| userId | String | yes | - | FK to User |
| token | String | yes | - | Unique, not hashed |
| used | Boolean | yes | false | Single-use flag |
| expiresAt | DateTime | yes | - | |
| createdAt | DateTime | yes | now() | |

Dormant while `EMAIL_ENABLED=false`. onDelete Cascade.

### RefreshToken
| field | type | required | default | notes |
|---|---|---|---|---|
| id | String | yes | uuid() | Primary key |
| userId | String | yes | - | FK to User |
| token | String | yes | - | Unique, SHA-256 hash (plaintext never stored) |
| revoked | Boolean | yes | false | |
| expiresAt | DateTime | yes | - | `REFRESH_TOKEN_TTL_MS` from each rotation (sliding) |
| createdAt | DateTime | yes | now() | |
| familyId | String | yes | - | Token family for reuse detection |
| replacedByTokenId | String | no | - | Self FK for the grace window |
| graceUsedAt | DateTime | no | - | Set once when the token is accepted again inside the grace window |

### SyncMarker
| field | type | required | default | notes |
|---|---|---|---|---|
| organizationId | String | yes | - | FK to Organization, `Cascade` |
| resource | SyncResource | yes | - | `organization`, `tanks`, `organizationRoles`, `readings` or `users` |
| changedAt | DateTime | yes | - | Database clock, set inside the transaction of the write; strictly increasing per row (`GREATEST(clock, previous + 1 ms)`) |

Primary key: `[organizationId, resource]`. One row per organization and resource, created by the first write; no row means "never written" and `GET /sync/state` answers `null`. Written only by `SyncMarkerRepository.touch`, called inside the write methods of `TankRepository`, `OrganizationRoleRepository`, `OrganizationRepository` and (T27) `ReadingRepository` (`correct`, `softDelete`; new readings do not move the `readings` marker).

### VerificationStatus (enum)
PENDING, SENT, VERIFIED, EXPIRED.

### SyncResource (enum)
organization, tanks, organizationRoles, readings, users.

### ReadingRevisionKind (enum)
correction, delete.

## Deleting users

* The three auth tables above use `onDelete: Cascade`: they are throwaway when the user goes (T5; this also fixes `DELETE /users/:id` failing with a foreign-key error).
* Domain records use Restrict: a user who owns readings cannot be deleted; the API answers 409. Only the super admin can delete users.
* No soft delete. `PaginationQueryDto` still has an `includeDeleted` field that does nothing (parking lot).
* Revisit (soft delete vs snapshot of the user's name) only if the product ever needs to remove users who own readings.

## Constraints and special SQL

### Partial unique index for the super admin
Migration `20260925105204_init`:
```sql
CREATE UNIQUE INDEX "User_isSuperAdmin_unique_true" ON "User"("isSuperAdmin") WHERE "isSuperAdmin" = true;
```
Only one super admin can exist.

### Manual SQL edits in migrations
None besides the index above. (`20260927120000_remove_tax_task` is auto-generated.)

## Seed data

Global roles `admin`, `manager`, `staff` with the default templates from `AGENTS.md`, plus the super admin from env (`prisma/seed.ts`, T9).

## Hashed vs unhashed storage

* bcrypt: `User.password`
* SHA-256: `RefreshToken.token`
* Not hashed: `EmailVerification.token`, `PasswordResetToken.token`

## Migrations (applied)

| migration folder | what it did |
|---|---|
| 20260925105204_init | User, Role, EmailVerification, TaxTask; partial unique index for the super admin |
| 20260926171308_add_password_reset_token | PasswordResetToken |
| 20260927120000_remove_tax_task | Dropped TaxTask and TaskStatus |
| 20260927183537_add_refresh_token | RefreshToken |
| 20261030195922_cascade_auth_tables | onDelete Cascade on EmailVerification, PasswordResetToken, RefreshToken |
| 20261104144709_refresh_token_family | RefreshToken: familyId, replacedByTokenId, graceUsedAt, indexes |
| 20261106065951_add_organizations | Organization, OrganizationRole, User.organizationId |
| 20261108015541_add_tanks | Tank |
| 20261108081710_add_readings | Reading and its first index |
| 20261113064432_add_reading_user_index | Reading index `[createdById, recordedAt, id]` (T23) |
| 20261114174727_add_sync_markers | SyncResource and SyncMarker (T24) |
| 20261117073441_add_reading_tank_index | Reading index `[tankId, recordedAt, id]` (T26) |
| 20261117203430_add_reading_corrections | Reading `updatedAt` (backfilled from `syncedAt`), `updatedById`, `deletedAt`, `deletedById`; table `ReadingRevision`; `SyncResource.readings` (T27) |
| 20261211132147_add_users_sync_marker | `SyncResource.users` (T29) |

Add a row here after each migration is run (the folder name carries a timestamp).

Last checked against `prisma/schema.prisma`: 2026-11-14.