import * as Location from "expo-location";
import { Platform } from "react-native";
import { GeoPoint } from "../types";

export const BHOPAL_CITY_FALLBACK: GeoPoint = {
  lat: 23.2599,
  lng: 77.4126,
};

let cachedLocation: GeoPoint | null = null;
let isRealGPSAcquired = false;
let locationWatchers: Array<(coords: GeoPoint) => void> = [];

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function toRealGeoPoint(loc: Location.LocationObject): GeoPoint {
  return {
    lat: Number(loc.coords.latitude.toFixed(6)),
    lng: Number(loc.coords.longitude.toFixed(6)),
    accuracyMeters:
      typeof loc.coords.accuracy === "number" ? Number(loc.coords.accuracy.toFixed(1)) : undefined,
    source: "gps",
    capturedAt: new Date(loc.timestamp || Date.now()).toISOString(),
  };
}

export const mobileLocation = {
  /**
   * Request real OS foreground location permission from user
   */
  async requestPermission(): Promise<boolean> {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      return status === "granted";
    } catch (e) {
      console.warn("Location permission request error:", e);
      return false;
    }
  },

  /**
   * Check if location permission is already granted
   */
  async checkPermission(): Promise<boolean> {
    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      return status === "granted";
    } catch {
      return false;
    }
  },

  /**
   * Fetch the current real hardware GPS coordinates of the mobile device (bounded wait)
   */
  async getCurrentLocation(): Promise<GeoPoint | null> {
    try {
      const hasPermission = await this.checkPermission();
      if (!hasPermission) {
        const granted = await this.requestPermission();
        if (!granted) return cachedLocation;
      }

      // Check if location services are enabled on the phone
      const isEnabled = await Location.hasServicesEnabledAsync();
      if (!isEnabled) {
        console.warn("Device location services (GPS) are turned off on mobile device.");
      }

      const position = await withTimeout(
        Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        }),
        6000,
        "High-accuracy GPS fix"
      );

      const coords = toRealGeoPoint(position);

      cachedLocation = coords;
      isRealGPSAcquired = true;
      locationWatchers.forEach((cb) => cb(coords));
      return coords;
    } catch (e) {
      console.warn("Failed to get high-accuracy current location, trying last known/balanced fix:", e);
      try {
        const lastKnown = await Location.getLastKnownPositionAsync();
        if (lastKnown) {
          const coords = toRealGeoPoint(lastKnown);
          cachedLocation = coords;
          isRealGPSAcquired = true;
          return coords;
        }
      } catch (lastErr) {
        console.warn("Last known position error:", lastErr);
      }
      try {
        const balanced = await withTimeout(
          Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          }),
          4000,
          "Balanced GPS fix"
        );
        const coords = toRealGeoPoint(balanced);
        cachedLocation = coords;
        isRealGPSAcquired = true;
        locationWatchers.forEach((cb) => cb(coords));
        return coords;
      } catch {
        return cachedLocation;
      }
    }
  },

  /**
   * Start live GPS position tracking stream (updates whenever user moves)
   */
  async startLiveTracking(
    onLocationUpdate: (coords: GeoPoint) => void
  ): Promise<() => void> {
    locationWatchers.push(onLocationUpdate);

    // If we already have a real GPS point, emit immediately
    if (cachedLocation) {
      onLocationUpdate(cachedLocation);
    }

    let subscription: Location.LocationSubscription | null = null;
    try {
      const hasPermission = await this.checkPermission();
      if (hasPermission) {
        subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 4000, // every 4 seconds
            distanceInterval: 5, // or when moved 5 meters
          },
          (loc) => {
            const coords = toRealGeoPoint(loc);
            cachedLocation = coords;
            isRealGPSAcquired = true;
            locationWatchers.forEach((cb) => cb(coords));
          }
        );
      }
    } catch (e) {
      console.warn("Error starting live GPS tracking subscription:", e);
    }

    return () => {
      locationWatchers = locationWatchers.filter((cb) => cb !== onLocationUpdate);
      if (subscription) {
        subscription.remove();
      }
    };
  },

  /**
   * Returns whether the location was acquired from real hardware GPS
   */
  isRealGPS(): boolean {
    return isRealGPSAcquired;
  },

  /**
   * Returns only a genuinely acquired hardware GPS fix (never a city fallback).
   */
  getLatestRealFix(): GeoPoint | null {
    return isRealGPSAcquired && cachedLocation ? cachedLocation : null;
  },

  /**
   * Get latest known location or fallback
   */
  getLatest(): GeoPoint {
    return cachedLocation || BHOPAL_CITY_FALLBACK;
  },
};
