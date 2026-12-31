// Generated from spec/filelayer.yaml (sha256 94e94f9eecd0dd50). Do not edit: change the spec and run npm run generate.

export const SCHEMAS = {
  "$defs": {
    "FileId": {
      "type": "string",
      "pattern": "^file_[0-9a-hjkmnp-tv-z]{26}$"
    },
    "UploadId": {
      "type": "string",
      "pattern": "^upl_[0-9a-hjkmnp-tv-z]{26}$"
    },
    "ShareId": {
      "type": "string",
      "pattern": "^shr_[0-9a-hjkmnp-tv-z]{26}$"
    },
    "AppId": {
      "description": "An id of the application's own (a user or a workspace). Opaque to Filelayer.",
      "type": "string",
      "minLength": 1,
      "maxLength": 255,
      "pattern": "^[^\\u0000-\\u001f\\u007f]+$"
    },
    "Role": {
      "type": "string",
      "enum": [
        "viewer",
        "member",
        "admin",
        "owner"
      ]
    },
    "Access": {
      "description": "private (the uploader, and admins if adminPrivateAccess is read), workspace (every member), public (also anyone at the file's publicUrl; needs allowPublic).",
      "type": "string",
      "enum": [
        "private",
        "workspace",
        "public"
      ]
    },
    "Duration": {
      "description": "Seconds as an integer, or a number with a unit (s, m, h, d) such as \"7d\".",
      "oneOf": [
        {
          "type": "integer",
          "minimum": 1
        },
        {
          "type": "string",
          "pattern": "^[1-9][0-9]{0,8}(s|m|h|d)$"
        }
      ]
    },
    "Timestamp": {
      "type": "string",
      "format": "date-time"
    },
    "ProjectId": {
      "type": "string",
      "pattern": "^prj_[0-9a-hjkmnp-tv-z]{26}$"
    },
    "PlanLimitDetails": {
      "description": "The details of plan_limit_reached, the same for every plan limit, so an agent has one error to handle.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "limit",
        "used",
        "max"
      ],
      "properties": {
        "limit": {
          "type": "string",
          "enum": [
            "units",
            "storage",
            "spend",
            "downloadsAfterLimit",
            "projects",
            "testProjects",
            "keys",
            "members"
          ],
          "description": "units, storage and spend are metered (spend is what the period has cost beyond the plan's price, in cents (the price and taxes never count; 0 while use stays within what the plan includes)); downloadsAfterLimit is the units of download an account keeps each month after it reaches its plan's limit (units on Free, spend on Pro), for files.content and files.downloadUrl with the project's key, never share links or public files: those stop at account.plan's limits.sharedUnits on Free (80% of the month's units) and at the spend limit on Pro; projects (live), testProjects, keys and members are counts. Every limit is of the account except keys, which is of the project (live keys of the project the call named). The same names are the keys of account.plan's limits and usage."
        },
        "used": {
          "type": "integer",
          "minimum": 0,
          "description": "Where the account (or, for keys, the project) is now, in the limit's own unit: units, bytes, cents beyond the plan's price, units of download, or a count."
        },
        "max": {
          "type": "integer",
          "minimum": 0,
          "description": "The limit, in the same unit."
        },
        "periodEnd": {
          "$ref": "#/$defs/Timestamp",
          "description": "When a limit that renews by period (units, spend, downloadsAfterLimit) starts again. Absent for the others."
        }
      }
    },
    "RequestId": {
      "type": "string",
      "minLength": 1,
      "maxLength": 128,
      "pattern": "^[A-Za-z0-9._:-]+$"
    },
    "RequestRecord": {
      "description": "A request as diagnostics.request tells it. Never its body, nor who made it.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "requestId",
        "operation",
        "status",
        "code",
        "region",
        "at"
      ],
      "properties": {
        "requestId": {
          "$ref": "#/$defs/RequestId"
        },
        "operation": {
          "type": [
            "string",
            "null"
          ],
          "pattern": "^[a-z][a-zA-Z]{0,30}\\.[a-z][a-zA-Z]{0,40}$",
          "description": "The operation, such as files.get; null when the request named none."
        },
        "status": {
          "type": "integer",
          "minimum": 100,
          "maximum": 599
        },
        "code": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 100,
          "description": "The error code it answered, one of this API's error codes, or null for a success."
        },
        "region": {
          "$ref": "#/$defs/Region"
        },
        "at": {
          "$ref": "#/$defs/Timestamp"
        }
      }
    },
    "KeyId": {
      "type": "string",
      "pattern": "^key_[0-9a-hjkmnp-tv-z]{26}$"
    },
    "SessionId": {
      "type": "string",
      "pattern": "^ses_[0-9a-hjkmnp-tv-z]{26}$"
    },
    "Region": {
      "description": "Where a project's files are stored, with their names, metadata, permissions and audit records: eu or us. Some data of every project is stored in the EU.",
      "type": "string",
      "pattern": "^[a-z][a-z0-9-]{0,30}[a-z0-9]$"
    },
    "Environment": {
      "description": "live for production, test for everything else. A test project is a project of its own, with fl_test_ keys; it does not count toward the plan's projects, and an account has up to 20 (limit testProjects).",
      "type": "string",
      "enum": [
        "live",
        "test"
      ]
    },
    "Project": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "name",
        "region",
        "environment",
        "createdAt"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/ProjectId"
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 100
        },
        "region": {
          "$ref": "#/$defs/Region"
        },
        "environment": {
          "$ref": "#/$defs/Environment"
        },
        "createdAt": {
          "$ref": "#/$defs/Timestamp"
        }
      }
    },
    "ApiKey": {
      "description": "An API key as listed. The key itself is never in it; Filelayer keeps a hash.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "projectId",
        "name",
        "environment",
        "visible",
        "createdAt",
        "lastUsedAt",
        "revokedAt"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/KeyId"
        },
        "projectId": {
          "$ref": "#/$defs/ProjectId"
        },
        "name": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 100
        },
        "environment": {
          "$ref": "#/$defs/Environment"
        },
        "visible": {
          "type": "string",
          "pattern": "^[0-9A-Za-z]{8}$",
          "description": "The first 8 of the key's 32 random characters, to tell keys apart in a list. It is not secret: the other 24 (about 143 bits) are never shown again, and visible alone does not authenticate."
        },
        "createdAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "lastUsedAt": {
          "oneOf": [
            {
              "$ref": "#/$defs/Timestamp"
            },
            {
              "type": "null"
            }
          ]
        },
        "revokedAt": {
          "oneOf": [
            {
              "$ref": "#/$defs/Timestamp"
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "NewApiKey": {
      "description": "An API key as keys.create answers it, the only time the whole key is shown.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "projectId",
        "name",
        "environment",
        "key",
        "visible",
        "createdAt",
        "lastUsedAt",
        "revokedAt"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/KeyId"
        },
        "projectId": {
          "$ref": "#/$defs/ProjectId"
        },
        "name": {
          "type": [
            "string",
            "null"
          ],
          "maxLength": 100
        },
        "environment": {
          "$ref": "#/$defs/Environment"
        },
        "key": {
          "type": "string",
          "pattern": "^fl_(live|test)_[0-9A-Za-z]{38}$",
          "description": "The whole key. Only in the answer to keys.create, and never shown again: Filelayer keeps a hash. After the prefix come 32 random characters and 6 of a CRC32 checksum over everything before them, which catches a key copied wrong; it is not a secret and proves nothing."
        },
        "visible": {
          "type": "string",
          "pattern": "^[0-9A-Za-z]{8}$",
          "description": "The first 8 of the key's 32 random characters, to tell keys apart in a list. It is not secret: the other 24 (about 143 bits) are never shown again, and visible alone does not authenticate."
        },
        "createdAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "lastUsedAt": {
          "oneOf": [
            {
              "$ref": "#/$defs/Timestamp"
            },
            {
              "type": "null"
            }
          ]
        },
        "revokedAt": {
          "oneOf": [
            {
              "$ref": "#/$defs/Timestamp"
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "Session": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "client",
        "createdAt",
        "lastUsedAt",
        "expiresAt",
        "current"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/SessionId"
        },
        "client": {
          "type": "string",
          "minLength": 1,
          "maxLength": 60,
          "pattern": "^[A-Za-z0-9 ._()+/-]+$",
          "description": "What asked for it, as auth.deviceStart was told."
        },
        "createdAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "lastUsedAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "expiresAt": {
          "$ref": "#/$defs/Timestamp",
          "description": "30 days after the last use, and never more than 90 after it was approved."
        },
        "current": {
          "type": "boolean",
          "description": "The token making this call."
        }
      }
    },
    "TimestampInput": {
      "type": "string",
      "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$",
      "description": "An RFC 3339 time, such as 2026-12-14T09:00:00Z."
    },
    "ActorContext": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "user",
        "workspace",
        "role"
      ],
      "properties": {
        "user": {
          "$ref": "#/$defs/AppId"
        },
        "workspace": {
          "$ref": "#/$defs/AppId"
        },
        "role": {
          "description": "Required: the user's role in this workspace, from the app's own records. Null means \"signed in, asking about this workspace, and not a member of it\". There is no default: an actor without role is refused with actor_role_missing, from the SDK and from the handler alike.",
          "oneOf": [
            {
              "$ref": "#/$defs/Role"
            },
            {
              "type": "null"
            }
          ]
        }
      }
    },
    "FileName": {
      "description": "A label, not a path. Two files may share a name. Control characters, slashes and invisible formatting characters that can make a name display as a different one are refused: bidirectional marks and overrides (U+061C, U+200E-U+200F, U+202A-U+202E, U+2066-U+2069), zero-width and invisible characters (U+200B, U+2060-U+2064, U+FEFF), interlinear annotation (U+FFF9-U+FFFB) and tags (U+E0000-U+E007F). Joiners (U+200C, U+200D) and variation selectors are allowed: scripts and emoji need them.",
      "type": "string",
      "minLength": 1,
      "maxLength": 255,
      "pattern": "^[^\\u0000-\\u001f\\u007f/\\\\\\u061c\\u200b\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}]+$"
    },
    "StoredFileName": {
      "description": "A file's name as stored, in an answer. The same as FileName, except that a file uploaded before 1.0.0-alpha.7 may hold an invisible formatting character FileName now refuses: it is kept and shown as it was, never changed. Escape a name when you display it.",
      "type": "string",
      "minLength": 1,
      "maxLength": 255,
      "pattern": "^[^\\u0000-\\u001f\\u007f/\\\\]+$"
    },
    "Metadata": {
      "description": "Free key-value data of the application. At most 16 keys and 2048 bytes as JSON.",
      "type": "object",
      "maxProperties": 16,
      "additionalProperties": {
        "type": [
          "string",
          "number",
          "boolean"
        ]
      }
    },
    "FileObject": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "name",
        "size",
        "contentType",
        "state",
        "access",
        "workspace",
        "uploadedBy",
        "version",
        "metadata",
        "createdAt",
        "updatedAt"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/FileId"
        },
        "name": {
          "$ref": "#/$defs/StoredFileName"
        },
        "size": {
          "type": "integer",
          "minimum": 0
        },
        "contentType": {
          "type": "string"
        },
        "state": {
          "type": "string",
          "enum": [
            "ready",
            "trashed"
          ]
        },
        "access": {
          "$ref": "#/$defs/Access"
        },
        "workspace": {
          "$ref": "#/$defs/AppId"
        },
        "uploadedBy": {
          "oneOf": [
            {
              "$ref": "#/$defs/AppId"
            },
            {
              "type": "null"
            }
          ]
        },
        "version": {
          "type": "integer",
          "minimum": 1,
          "description": "Always 1 in A1. Versions arrive in A2 on the same field."
        },
        "metadata": {
          "$ref": "#/$defs/Metadata"
        },
        "createdAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "updatedAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "publicUrl": {
          "type": "string",
          "format": "uri",
          "description": "Present only while access is public. Stable: it does not expire and does not change while the file is public."
        },
        "trashedAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "purgeAfter": {
          "$ref": "#/$defs/Timestamp",
          "description": "When the bytes of a trashed file are removed; restore works until then."
        },
        "openLinks": {
          "type": "integer",
          "minimum": 0,
          "description": "Only in the answer to files.setAccess: how many of the file's share links are still open (not revoked, expired or used up)."
        }
      }
    },
    "SignedRequest": {
      "description": "One HTTP request the client sends as given, with exactly these headers, before expiresAt.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "method",
        "url",
        "headers",
        "expiresAt"
      ],
      "properties": {
        "method": {
          "type": "string",
          "enum": [
            "PUT"
          ]
        },
        "url": {
          "type": "string",
          "format": "uri"
        },
        "headers": {
          "type": "object",
          "additionalProperties": {
            "type": "string"
          }
        },
        "expiresAt": {
          "$ref": "#/$defs/Timestamp"
        }
      }
    },
    "SignedPart": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "partNumber",
        "size",
        "put"
      ],
      "properties": {
        "partNumber": {
          "type": "integer",
          "minimum": 1,
          "maximum": 10000
        },
        "size": {
          "type": "integer",
          "minimum": 1
        },
        "put": {
          "$ref": "#/$defs/SignedRequest"
        }
      }
    },
    "Upload": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "fileId",
        "state",
        "strategy",
        "size",
        "expiresAt"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/UploadId"
        },
        "fileId": {
          "$ref": "#/$defs/FileId"
        },
        "state": {
          "type": "string",
          "enum": [
            "open",
            "completed",
            "aborted",
            "expired"
          ]
        },
        "strategy": {
          "type": "string",
          "enum": [
            "single",
            "multipart"
          ]
        },
        "size": {
          "type": "integer",
          "minimum": 0
        },
        "expiresAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "put": {
          "$ref": "#/$defs/SignedRequest",
          "description": "Present when strategy is single and the upload is open."
        },
        "partSize": {
          "type": "integer",
          "minimum": 5242880,
          "description": "Multipart only. Every part has this size except the last."
        },
        "partCount": {
          "type": "integer",
          "minimum": 1,
          "maximum": 10000
        },
        "received": {
          "type": "array",
          "items": {
            "type": "integer",
            "minimum": 1
          },
          "description": "Multipart only. The part numbers the storage already holds, as the storage reports them."
        },
        "parts": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/SignedPart"
          },
          "description": "Multipart, in the answer to uploads.create only. Signed requests for the first parts; ask uploads.signParts for the rest."
        }
      }
    },
    "Share": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "kind",
        "fileId",
        "expiresAt",
        "maxDownloads",
        "downloadCount",
        "createdBy",
        "createdAt",
        "revokedAt",
        "active"
      ],
      "properties": {
        "id": {
          "$ref": "#/$defs/ShareId"
        },
        "kind": {
          "type": "string",
          "enum": [
            "link"
          ],
          "description": "A1 has links only. Shares with members, roles and agents arrive later as new kinds."
        },
        "fileId": {
          "$ref": "#/$defs/FileId"
        },
        "url": {
          "type": "string",
          "format": "uri",
          "description": "Only in the answer to shares.link. It carries the secret and is never shown again."
        },
        "expiresAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "maxDownloads": {
          "oneOf": [
            {
              "type": "integer",
              "minimum": 1,
              "maximum": 1000000
            },
            {
              "type": "null"
            }
          ]
        },
        "downloadCount": {
          "type": "integer",
          "minimum": 0
        },
        "createdBy": {
          "oneOf": [
            {
              "$ref": "#/$defs/AppId"
            },
            {
              "type": "null"
            }
          ]
        },
        "createdAt": {
          "$ref": "#/$defs/Timestamp"
        },
        "revokedAt": {
          "oneOf": [
            {
              "$ref": "#/$defs/Timestamp"
            },
            {
              "type": "null"
            }
          ]
        },
        "active": {
          "type": "boolean",
          "description": "False once revoked, expired, used up, or when its file is in the trash."
        }
      }
    },
    "AuditAction": {
      "type": "string",
      "description": "The operation's audit name; upload.expire and file.purge for what jobs.run removes; trash.empty for a trashed file trash.empty made due now; audit.retention for a change of auditRetention. New values may appear within v1, as with every enum (conventions.output).",
      "enum": [
        "upload.create",
        "upload.complete",
        "upload.abort",
        "upload.expire",
        "file.list",
        "file.get",
        "file.download",
        "file.trash",
        "file.restore",
        "file.access",
        "file.purge",
        "trash.empty",
        "share.create",
        "share.list",
        "share.revoke",
        "link.download",
        "audit.list",
        "audit.export",
        "audit.retention",
        "settings.register"
      ]
    },
    "AuditEvent": {
      "description": "An event as audit.list shows it, to a reader in one workspace.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "at",
        "action",
        "decision",
        "reason",
        "actor",
        "workspace",
        "fileId",
        "shareId",
        "uploadId",
        "private",
        "external",
        "requestId"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^aud_[0-9a-hjkmnp-tv-z]{26}$",
          "description": "Opaque, and different from the event's id in audit.export: it says nothing about other workspaces' events."
        },
        "at": {
          "$ref": "#/$defs/Timestamp"
        },
        "action": {
          "$ref": "#/$defs/AuditAction"
        },
        "decision": {
          "type": "string",
          "enum": [
            "allow",
            "deny"
          ]
        },
        "reason": {
          "type": [
            "string",
            "null"
          ],
          "description": "deny: the error code the caller got (not_found, forbidden's role_too_low or not_owner, payload_too_large ...), except link.download, where the visitor got not_found and reason says why: link_revoked (a person revoked it, or files.setAccess did), file_trashed (trashing a file revokes its links, for good), file_purged, link_expired or link_used_up. When the app's fileAccess refused, the caller got not_found and reason is app_rule, app_rule:<the app's reason>, app_rule_error or app_rule_timeout. allow: null, or for file.access the access it set (access:workspace)."
        },
        "actor": {
          "oneOf": [
            {
              "$ref": "#/$defs/AppId"
            },
            {
              "type": "null"
            }
          ],
          "description": "The app's user id. null for a link or public download, which no signed-in user makes."
        },
        "workspace": {
          "$ref": "#/$defs/AppId",
          "description": "The reader's workspace: audit.list shows no other."
        },
        "fileId": {
          "oneOf": [
            {
              "$ref": "#/$defs/FileId"
            },
            {
              "type": "null"
            }
          ],
          "description": "null when the file is not this workspace's, or private is true."
        },
        "shareId": {
          "oneOf": [
            {
              "$ref": "#/$defs/ShareId"
            },
            {
              "type": "null"
            }
          ],
          "description": "null when the share is not on a file of this workspace, or private is true."
        },
        "uploadId": {
          "oneOf": [
            {
              "$ref": "#/$defs/UploadId"
            },
            {
              "type": "null"
            }
          ],
          "description": "null when the upload is not this workspace's, or private is true."
        },
        "private": {
          "type": "boolean",
          "description": "True when the event is about another member's private file the reader may not read now (adminPrivateAccess none), judged by the file's current access, or about a file purged since. Then fileId, shareId and uploadId are null."
        },
        "external": {
          "type": "boolean",
          "description": "True for an attempt on this workspace's file by someone of another workspace: actor is null, and nothing of where it came from is shown. The asker got the same not_found as for a file that does not exist; their own workspace's trail has the attempt, without this file's id. Accepted limits: writing this row makes the answer some microseconds slower than for a file that does not exist, so someone who already holds a file id (ids are not guessable) could time it to learn that it exists elsewhere; and each attempt adds one event here, so a known id can fill this trail. Both attempts stay in both trails."
        },
        "requestId": {
          "type": [
            "string",
            "null"
          ],
          "description": "The request's x-request-id, to find it in the app's logs."
        }
      }
    },
    "AuditExportEvent": {
      "description": "An event as audit.export ships it: every workspace, every id.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id",
        "at",
        "action",
        "decision",
        "reason",
        "actor",
        "workspace",
        "fileId",
        "shareId",
        "uploadId",
        "external",
        "requestId"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^aud_[0-9]{1,19}$",
          "description": "aud_ and a number that grows with every event of the project. after takes it."
        },
        "at": {
          "$ref": "#/$defs/Timestamp"
        },
        "action": {
          "$ref": "#/$defs/AuditAction"
        },
        "decision": {
          "type": "string",
          "enum": [
            "allow",
            "deny"
          ]
        },
        "reason": {
          "type": [
            "string",
            "null"
          ],
          "description": "As in AuditEvent. For audit.retention, the old and new values (from:null to:90d)."
        },
        "actor": {
          "oneOf": [
            {
              "$ref": "#/$defs/AppId"
            },
            {
              "type": "null"
            }
          ]
        },
        "workspace": {
          "oneOf": [
            {
              "$ref": "#/$defs/AppId"
            },
            {
              "type": "null"
            }
          ],
          "description": "null for events of no workspace: audit.export, audit.retention, settings.register."
        },
        "fileId": {
          "oneOf": [
            {
              "$ref": "#/$defs/FileId"
            },
            {
              "type": "null"
            }
          ]
        },
        "shareId": {
          "oneOf": [
            {
              "$ref": "#/$defs/ShareId"
            },
            {
              "type": "null"
            }
          ]
        },
        "uploadId": {
          "oneOf": [
            {
              "$ref": "#/$defs/UploadId"
            },
            {
              "type": "null"
            }
          ]
        },
        "external": {
          "type": "boolean",
          "description": "As in AuditEvent. The attempt is also an event of the asker's workspace, with the asker and without the file."
        },
        "requestId": {
          "type": [
            "string",
            "null"
          ]
        }
      }
    },
    "__Settings": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "defaultAccess": {
          "type": "string",
          "enum": [
            "private",
            "workspace"
          ],
          "default": "private"
        },
        "allowPublic": {
          "type": "boolean",
          "default": false
        },
        "adminPrivateAccess": {
          "type": "string",
          "enum": [
            "none",
            "read"
          ],
          "default": "none"
        },
        "linkSharing": {
          "type": "string",
          "enum": [
            "owner",
            "members"
          ],
          "default": "owner"
        },
        "maxUploadBytes": {
          "type": "integer",
          "minimum": 1,
          "maximum": 5492189429760,
          "default": 5368709120
        },
        "allowedContentTypes": {
          "type": [
            "array",
            "null"
          ],
          "items": {
            "type": "string"
          },
          "default": null
        },
        "multipartThresholdBytes": {
          "type": "integer",
          "minimum": 5242880,
          "default": 16777216
        },
        "linkLifetimeDefault": {
          "$ref": "#/$defs/Duration",
          "default": "7d"
        },
        "linkLifetimeMax": {
          "$ref": "#/$defs/Duration",
          "default": "30d"
        },
        "downloadUrlLifetime": {
          "$ref": "#/$defs/Duration",
          "default": "60s"
        },
        "trashRetention": {
          "$ref": "#/$defs/Duration",
          "default": "30d"
        },
        "auditRetention": {
          "oneOf": [
            {
              "type": "string",
              "pattern": "^([3-9][0-9]|[1-9][0-9]{2,5})d$"
            },
            {
              "type": "null"
            }
          ],
          "default": null
        },
        "delivery": {
          "type": "string",
          "enum": [
            "redirect",
            "proxy"
          ],
          "default": "redirect"
        }
      }
    }
  },
  "operations": {
    "uploads.create": {
      "path": null,
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "name",
          "size"
        ],
        "properties": {
          "name": {
            "$ref": "#/$defs/FileName"
          },
          "size": {
            "type": "integer",
            "minimum": 0
          },
          "contentType": {
            "type": "string",
            "minLength": 1,
            "maxLength": 255,
            "default": "application/octet-stream"
          },
          "access": {
            "$ref": "#/$defs/Access",
            "description": "Default: the defaultAccess setting. public needs allowPublic."
          },
          "metadata": {
            "$ref": "#/$defs/Metadata"
          }
        }
      },
      "output": {
        "$ref": "#/$defs/Upload"
      }
    },
    "uploads.get": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "uploadId"
        ],
        "properties": {
          "uploadId": {
            "$ref": "#/$defs/UploadId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "$ref": "#/$defs/Upload"
      }
    },
    "uploads.signParts": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "uploadId"
        ],
        "properties": {
          "uploadId": {
            "$ref": "#/$defs/UploadId"
          }
        }
      },
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "partNumbers"
        ],
        "properties": {
          "partNumbers": {
            "type": "array",
            "minItems": 1,
            "maxItems": 100,
            "uniqueItems": true,
            "items": {
              "type": "integer",
              "minimum": 1,
              "maximum": 10000
            }
          }
        }
      },
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "parts"
        ],
        "properties": {
          "parts": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/SignedPart"
            }
          }
        }
      }
    },
    "uploads.complete": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "uploadId"
        ],
        "properties": {
          "uploadId": {
            "$ref": "#/$defs/UploadId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "$ref": "#/$defs/FileObject"
      }
    },
    "uploads.abort": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "uploadId"
        ],
        "properties": {
          "uploadId": {
            "$ref": "#/$defs/UploadId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "files.list": {
      "path": null,
      "query": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 200,
            "default": 50
          },
          "cursor": {
            "type": "string",
            "minLength": 1,
            "maxLength": 512
          },
          "uploadedBy": {
            "$ref": "#/$defs/AppId",
            "description": "Only files this user uploaded."
          },
          "state": {
            "type": "string",
            "enum": [
              "ready",
              "trashed"
            ],
            "default": "ready",
            "description": "trashed lists the trash: the files this actor may restore. A file past its purgeAfter is not listed, as restore refuses it, though its bytes stay stored and counted until jobs.run removes them; jobs.run({ dryRun: true }) counts those files."
          }
        }
      },
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "files",
          "nextCursor"
        ],
        "properties": {
          "files": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/FileObject"
            }
          },
          "nextCursor": {
            "type": [
              "string",
              "null"
            ]
          }
        }
      }
    },
    "files.get": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "$ref": "#/$defs/FileObject"
      }
    },
    "files.downloadUrl": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "disposition": {
            "type": "string",
            "enum": [
              "attachment",
              "inline"
            ],
            "default": "attachment",
            "description": "Inline only for PNG, JPEG, GIF, WebP and AVIF images, video, audio, PDF and UTF-8 plain text; every other type is sent as attachment."
          }
        }
      },
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "url",
          "expiresAt"
        ],
        "properties": {
          "url": {
            "type": "string",
            "format": "uri"
          },
          "expiresAt": {
            "$ref": "#/$defs/Timestamp"
          }
        }
      }
    },
    "files.content": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "disposition": {
            "type": "string",
            "enum": [
              "attachment",
              "inline"
            ],
            "default": "attachment"
          }
        }
      },
      "body": null,
      "output": null
    },
    "files.delete": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "files.restore": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "$ref": "#/$defs/FileObject"
      }
    },
    "files.setAccess": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "access"
        ],
        "properties": {
          "access": {
            "$ref": "#/$defs/Access"
          },
          "revokeLinks": {
            "type": "boolean",
            "description": "Revoke the file's share links. Default: true when the call changes the file to private from workspace or public, false otherwise, a file already private included."
          }
        }
      },
      "output": {
        "$ref": "#/$defs/FileObject"
      }
    },
    "public.content": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId",
          "name"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          },
          "name": {
            "type": "string",
            "minLength": 1,
            "maxLength": 255
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "shares.link": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "expiresIn": {
            "$ref": "#/$defs/Duration"
          },
          "maxDownloads": {
            "oneOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 1000000
              },
              {
                "type": "null"
              }
            ],
            "default": null
          }
        }
      },
      "output": {
        "$ref": "#/$defs/Share"
      }
    },
    "shares.list": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "fileId"
        ],
        "properties": {
          "fileId": {
            "$ref": "#/$defs/FileId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "shares"
        ],
        "properties": {
          "shares": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/Share"
            }
          }
        }
      }
    },
    "shares.revoke": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "shareId"
        ],
        "properties": {
          "shareId": {
            "$ref": "#/$defs/ShareId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "links.content": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "secret"
        ],
        "properties": {
          "secret": {
            "type": "string",
            "pattern": "^[A-Za-z0-9_-]{43}$"
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "audit.list": {
      "path": null,
      "query": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 200,
            "default": 50
          },
          "cursor": {
            "type": "string",
            "minLength": 1,
            "maxLength": 512
          },
          "fileId": {
            "$ref": "#/$defs/FileId",
            "description": "Only events about this file, including after it was trashed or purged. Events the reader sees as private are not found by it."
          },
          "user": {
            "$ref": "#/$defs/AppId",
            "description": "Only events of this user."
          },
          "decision": {
            "type": "string",
            "enum": [
              "allow",
              "deny"
            ]
          },
          "action": {
            "$ref": "#/$defs/AuditAction"
          },
          "since": {
            "$ref": "#/$defs/TimestampInput",
            "description": "Only events at or after this time."
          },
          "until": {
            "$ref": "#/$defs/TimestampInput",
            "description": "Only events before this time."
          }
        }
      },
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "events",
          "nextCursor"
        ],
        "properties": {
          "events": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/AuditEvent"
            }
          },
          "nextCursor": {
            "type": [
              "string",
              "null"
            ]
          }
        }
      }
    },
    "audit.export": {
      "path": null,
      "query": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "after": {
            "type": "string",
            "pattern": "^aud_[0-9]{1,19}$",
            "description": "Only events after this one. Without it, from the oldest kept."
          },
          "until": {
            "$ref": "#/$defs/TimestampInput",
            "description": "Only events before this time."
          },
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 100000,
            "default": 10000,
            "description": "At most this many events in one call."
          }
        }
      },
      "body": null,
      "output": {
        "type": "string",
        "description": "NDJSON: one AuditExportEvent per line, oldest first. Fewer lines than limit means there are no more for now."
      }
    },
    "settings.register": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "hash"
        ],
        "properties": {
          "hash": {
            "type": "string",
            "pattern": "^sha256-[0-9a-f]{64}$",
            "description": "sha256- and the hex SHA-256 of the JSON {publicBase, settings} with sorted keys. Every other call names it in Filelayer-Settings-Hash."
          }
        }
      },
      "query": null,
      "body": {
        "$ref": "#/$defs/__Settings"
      },
      "output": null
    },
    "diagnostics.request": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "requestId"
        ],
        "properties": {
          "requestId": {
            "$ref": "#/$defs/RequestId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "$ref": "#/$defs/RequestRecord"
      }
    },
    "auth.deviceStart": {
      "path": null,
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "client"
        ],
        "properties": {
          "client": {
            "type": "string",
            "minLength": 1,
            "maxLength": 60,
            "pattern": "^[A-Za-z0-9 ._()+/-]+$",
            "description": "What is asking, shown on the approval page: 1 to 60 letters, digits, spaces and . _ ( ) + / -, such as filelayer-cli/1.0.0 (darwin)."
          }
        }
      },
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "deviceCode",
          "userCode",
          "verificationUri",
          "verificationUriComplete",
          "expiresIn",
          "interval"
        ],
        "properties": {
          "deviceCode": {
            "type": "string",
            "minLength": 32,
            "maxLength": 128,
            "description": "Secret. Only for auth.deviceToken; never shown to the person."
          },
          "userCode": {
            "type": "string",
            "pattern": "^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$",
            "description": "What the person checks on the page."
          },
          "verificationUri": {
            "type": "string",
            "format": "uri"
          },
          "verificationUriComplete": {
            "type": "string",
            "format": "uri",
            "description": "verificationUri with the userCode already filled in."
          },
          "expiresIn": {
            "type": "integer",
            "minimum": 1,
            "maximum": 600
          },
          "interval": {
            "type": "integer",
            "minimum": 1
          }
        }
      }
    },
    "auth.deviceToken": {
      "path": null,
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "deviceCode"
        ],
        "properties": {
          "deviceCode": {
            "type": "string",
            "minLength": 32,
            "maxLength": 128
          }
        }
      },
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "accountToken",
          "expiresAt",
          "account"
        ],
        "properties": {
          "accountToken": {
            "type": "string",
            "pattern": "^fl_acct_[0-9A-Za-z]{38}$",
            "description": "Secret. Reaches the account operations only, never files. Kept by the CLI in ~/.config/filelayer/credentials with mode 600."
          },
          "expiresAt": {
            "$ref": "#/$defs/Timestamp"
          },
          "account": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "id",
              "email"
            ],
            "properties": {
              "id": {
                "type": "string",
                "pattern": "^act_[0-9a-hjkmnp-tv-z]{26}$"
              },
              "email": {
                "type": "string",
                "minLength": 3,
                "maxLength": 320
              }
            }
          }
        }
      }
    },
    "auth.logout": {
      "path": null,
      "query": null,
      "body": null,
      "output": null
    },
    "auth.sessions": {
      "path": null,
      "query": null,
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "sessions"
        ],
        "properties": {
          "sessions": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/Session"
            }
          }
        }
      }
    },
    "auth.revokeSession": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "sessionId"
        ],
        "properties": {
          "sessionId": {
            "$ref": "#/$defs/SessionId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "projects.create": {
      "path": null,
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "name",
          "region"
        ],
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1,
            "maxLength": 100
          },
          "region": {
            "$ref": "#/$defs/Region",
            "description": "Where the project's files, with their names, metadata, permissions and audit records, are stored: eu or us. Some data of every project is stored in the EU (https://filelayer.dev/managed/dpa, clause 6). Required: there is no default, and it cannot be changed later. The choice is the customer's: an agent asks the person."
          },
          "environment": {
            "$ref": "#/$defs/Environment",
            "default": "test"
          }
        }
      },
      "output": {
        "$ref": "#/$defs/Project"
      }
    },
    "projects.list": {
      "path": null,
      "query": null,
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "projects"
        ],
        "properties": {
          "projects": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/Project"
            }
          }
        }
      }
    },
    "projects.rename": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "projectId"
        ],
        "properties": {
          "projectId": {
            "$ref": "#/$defs/ProjectId"
          }
        }
      },
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "name"
        ],
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1,
            "maxLength": 100
          }
        }
      },
      "output": {
        "$ref": "#/$defs/Project"
      }
    },
    "keys.create": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "projectId"
        ],
        "properties": {
          "projectId": {
            "$ref": "#/$defs/ProjectId"
          }
        }
      },
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1,
            "maxLength": 100
          }
        }
      },
      "output": {
        "$ref": "#/$defs/NewApiKey"
      }
    },
    "keys.list": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "projectId"
        ],
        "properties": {
          "projectId": {
            "$ref": "#/$defs/ProjectId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "keys"
        ],
        "properties": {
          "keys": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/ApiKey"
            }
          }
        }
      }
    },
    "keys.revoke": {
      "path": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "keyId"
        ],
        "properties": {
          "keyId": {
            "$ref": "#/$defs/KeyId"
          }
        }
      },
      "query": null,
      "body": null,
      "output": null
    },
    "account.plan": {
      "path": null,
      "query": null,
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "plan",
          "periodStart",
          "periodEnd",
          "limits",
          "usage",
          "projects"
        ],
        "properties": {
          "plan": {
            "type": "string",
            "minLength": 1,
            "maxLength": 50,
            "description": "free or pro."
          },
          "periodStart": {
            "$ref": "#/$defs/Timestamp"
          },
          "periodEnd": {
            "$ref": "#/$defs/Timestamp"
          },
          "limits": {
            "type": "object",
            "additionalProperties": {
              "type": [
                "integer",
                "null"
              ],
              "minimum": 0
            },
            "description": "Each limit of the plan, by the names of PlanLimitDetails.limit, in the same units (spend in cents, storage in bytes); null is no limit. spend is the most a period may cost beyond the plan's price, in cents, as set with account.setSpendLimit. One more key, sharedUnits: the month's units at which share links and public files stop opening (on Free, 80% of units); null on Pro, where they stop at the spend limit, and at the included units when the spend limit is 0. Compare it with usage.units."
          },
          "usage": {
            "type": "object",
            "additionalProperties": {
              "type": "integer",
              "minimum": 0
            },
            "description": "The account's use this period, by the same names and in the same units: spend is what the period has cost beyond the plan's price, in cents (the price and taxes never count; 0 while use stays within what the plan includes), downloadsAfterLimit the units of download used after the plan's limit was reached."
          },
          "projects": {
            "type": "array",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "id",
                "usage"
              ],
              "properties": {
                "id": {
                  "$ref": "#/$defs/ProjectId"
                },
                "usage": {
                  "type": "object",
                  "additionalProperties": {
                    "type": "integer",
                    "minimum": 0
                  },
                  "description": "Use this period, by the names of limits."
                }
              }
            }
          }
        }
      }
    },
    "account.setSpendLimit": {
      "path": null,
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "cents"
        ],
        "properties": {
          "cents": {
            "type": "integer",
            "minimum": 0,
            "maximum": 100000000,
            "description": "The most a period may cost beyond the plan's price, in cents; the price and taxes never count. 0 is never more than the plan's price. Lower than what the period has already cost beyond the price: that stays, and nothing more is charged. Higher: it counts from now."
          }
        }
      },
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "spend",
          "spent",
          "periodEnd"
        ],
        "properties": {
          "spend": {
            "type": "integer",
            "minimum": 0,
            "description": "The limit now, in cents."
          },
          "spent": {
            "type": "integer",
            "minimum": 0,
            "description": "What this period has cost beyond the plan's price, in cents, on the same base as spend."
          },
          "periodEnd": {
            "$ref": "#/$defs/Timestamp"
          }
        }
      }
    },
    "account.usageHistory": {
      "path": null,
      "query": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 24,
            "default": 12
          },
          "cursor": {
            "type": "string",
            "minLength": 1,
            "maxLength": 512
          }
        }
      },
      "body": null,
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "periods",
          "nextCursor"
        ],
        "properties": {
          "periods": {
            "type": "array",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": [
                "plan",
                "periodStart",
                "periodEnd",
                "usage"
              ],
              "properties": {
                "plan": {
                  "type": [
                    "string",
                    "null"
                  ],
                  "minLength": 1,
                  "maxLength": 50,
                  "description": "The account's plan at the last use recorded in that period: free or pro. null for a period before Managed recorded it."
                },
                "periodStart": {
                  "$ref": "#/$defs/Timestamp"
                },
                "periodEnd": {
                  "$ref": "#/$defs/Timestamp"
                },
                "usage": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "units",
                    "downloadsAfterLimit"
                  ],
                  "description": "The account's use in that period, in the units of account.plan's usage. A past period has no spend and no storage: Managed keeps neither for a period that has ended.",
                  "properties": {
                    "units": {
                      "type": "integer",
                      "minimum": 0
                    },
                    "downloadsAfterLimit": {
                      "type": "integer",
                      "minimum": 0
                    }
                  }
                }
              }
            }
          },
          "nextCursor": {
            "type": [
              "string",
              "null"
            ]
          }
        }
      }
    },
    "account.requestDeletion": {
      "path": null,
      "query": null,
      "body": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "confirm"
        ],
        "properties": {
          "confirm": {
            "type": "string",
            "minLength": 3,
            "maxLength": 320,
            "description": "The account's email address, typed by the person who asks, compared without regard to case or surrounding spaces. It guards against asking by mistake and does not confirm anything: the link mailed to that address does. Anything else is invalid_argument with param confirm and nothing is mailed. An agent asks the person for it and never fills it in itself."
          }
        }
      },
      "output": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "status",
          "requestedOn"
        ],
        "properties": {
          "status": {
            "type": "string",
            "enum": [
              "confirmation_sent",
              "confirmed"
            ],
            "description": "confirmation_sent (202): a link was mailed to the account's email address and nothing will be deleted until it is confirmed from there. confirmed (200): the request is valid."
          },
          "requestedOn": {
            "oneOf": [
              {
                "$ref": "#/$defs/Timestamp"
              },
              {
                "type": "null"
              }
            ],
            "description": "The day the request was confirmed, at 00:00 UTC: the 30 calendar days count from it. null while status is confirmation_sent."
          }
        }
      }
    }
  }
} as const;
