// Generated from spec/filelayer.yaml (sha256 30c999cad8231981). Do not edit: change the spec and run npm run generate.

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
      "description": "A label, not a path. Two files may share a name.",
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
          "$ref": "#/$defs/FileName"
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
            "description": "trashed lists the trash: the files this actor may restore."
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
    }
  }
} as const;
