export interface LogFields {
  event: string;
  [key: string]: unknown;
}

export interface Logger {
  info(fields: LogFields): void;
  error(fields: LogFields): void;
}

export const consoleLogger: Logger = {
  info: (fields) => console.log(JSON.stringify(fields)),
  error: (fields) => console.error(JSON.stringify(fields)),
};
