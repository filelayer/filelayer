// Generated from spec/filelayer.yaml (sha256 fee85ba269eda81b). Do not edit: change the spec and run npm run generate.

export interface Validator {
  (value: unknown): boolean;
  errors?: Array<{ instancePath: string; message?: string; params?: Record<string, unknown> }> | null;
}

export declare const VALIDATORS: {
  "actor": Validator;
  "settings": Validator;
  "uploads.create.body": Validator;
  "uploads.signParts.body": Validator;
  "files.list.query": Validator;
  "files.downloadUrl.body": Validator;
  "files.content.query": Validator;
  "files.setAccess.body": Validator;
  "shares.link.body": Validator;
  "audit.list.query": Validator;
  "audit.export.query": Validator;
  "settings.register.body": Validator;
};
