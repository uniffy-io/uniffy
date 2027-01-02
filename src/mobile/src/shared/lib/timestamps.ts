import { create } from "@bufbuild/protobuf";
import { TimestampSchema, timestampDate } from "@bufbuild/protobuf/wkt";
import type { Timestamp } from "@bufbuild/protobuf/wkt";

export function isoToTimestamp(iso: string): Timestamp {
  return create(TimestampSchema, {
    seconds: BigInt(Math.floor(new Date(iso).getTime() / 1000)),
    nanos: 0,
  });
}

/** "" for a time that is not set. */
export function timestampToIso(timestamp: Timestamp | undefined): string {
  return timestamp ? timestampDate(timestamp).toISOString() : "";
}

/** 0 for a time that is not set. */
export function timestampSeconds(timestamp: Timestamp | undefined): number {
  return timestamp ? Number(timestamp.seconds) : 0;
}
