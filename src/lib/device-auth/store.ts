import { isDeviceAuthDevStoreEnabled } from "@/lib/device-auth/config";
import { memoryDeviceStore } from "@/lib/device-auth/memory-store";
import { supabaseDeviceStore } from "@/lib/device-auth/supabase-store";

export type DeviceStore = Omit<typeof memoryDeviceStore, "resetAll">;

export function getDeviceStore(): DeviceStore {
  if (isDeviceAuthDevStoreEnabled()) {
    return memoryDeviceStore;
  }
  return supabaseDeviceStore;
}

export function resetDevDeviceStore(): void {
  if (isDeviceAuthDevStoreEnabled()) {
    memoryDeviceStore.resetAll();
  }
}
