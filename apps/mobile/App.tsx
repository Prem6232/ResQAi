import React, { useState, useEffect, useRef, useCallback } from "react";
import { ActivityIndicator, Alert, AppState, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { COLORS } from "./src/theme";
import {
  Role,
  IncidentCategory,
  CitizenReport,
  NearbyAlert,
  ResponderJob,
  ResponderProfile,
  TrustedContact,
  UserProfile,
  GeoPoint,
  NotificationItem,
  NotificationPreferences,
} from "./src/types";

import { mobileApi } from "./src/services/api";
import { mobileRealtime } from "./src/services/realtime";
import { mobileLocation, BHOPAL_CITY_FALLBACK } from "./src/services/location";
import {
  applyAvailableUpdate,
  AvailableAppUpdate,
  checkForAppUpdate,
} from "./src/services/appUpdater";
import {
  registerForPushNotifications,
  unregisterPushNotifications,
  subscribeNotificationResponses,
  triggerLocalAlertNotification,
} from "./src/services/notifications";

import { SafeHeader } from "./src/components/common/SafeHeader";
import { BottomNav, CitizenTab, ResponderTab } from "./src/components/common/BottomNav";
import { RoleSwitcherModal } from "./src/components/common/RoleSwitcher";
import { ReportWizardModal } from "./src/components/modals/ReportWizardModal";
import { PermissionsModal } from "./src/components/modals/PermissionsModal";
import { AppUpdateModal } from "./src/components/modals/AppUpdateModal";
import { NotificationInboxModal } from "./src/components/modals/NotificationInboxModal";
import { AuthScreen } from "./src/screens/auth/AuthScreen";

// Screens for Citizen and Responder
import { CitizenHomeScreen } from "./src/screens/citizen/CitizenHomeScreen";
import { CitizenAlertsScreen } from "./src/screens/citizen/CitizenAlertsScreen";
import { CitizenMyReportsScreen } from "./src/screens/citizen/CitizenMyReportsScreen";
import { CitizenContactsScreen } from "./src/screens/citizen/CitizenContactsScreen";

import { ResponderFeedScreen } from "./src/screens/responder/ResponderFeedScreen";
import { ResponderActiveNavScreen } from "./src/screens/responder/ResponderActiveNavScreen";
import { ResponderHistoryScreen } from "./src/screens/responder/ResponderHistoryScreen";
import { ResponderStatusScreen } from "./src/screens/responder/ResponderStatusScreen";

export default function App() {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const [permissionsModalVisible, setPermissionsModalVisible] = useState<boolean>(false);
  const [availableUpdate, setAvailableUpdate] = useState<AvailableAppUpdate | null>(null);
  const [updateModalVisible, setUpdateModalVisible] = useState<boolean>(false);
  const [installingUpdate, setInstallingUpdate] = useState<boolean>(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const updateDismissedRef = useRef<boolean>(false);

  const runUpdateCheck = useCallback(async () => {
    if (updateDismissedRef.current) return;
    const found = await checkForAppUpdate();
    if (found) {
      setAvailableUpdate(found);
      setUpdateError(null);
      setUpdateModalVisible(true);
    }
  }, []);

  useEffect(() => {
    void runUpdateCheck();
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void runUpdateCheck();
      }
    });
    return () => sub.remove();
  }, [runUpdateCheck]);

  const handleInstallUpdate = async () => {
    if (!availableUpdate || installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    try {
      await applyAvailableUpdate(availableUpdate);
    } catch {
      setUpdateError("Could not apply update right now. Please try again on a stable connection.");
    } finally {
      setInstallingUpdate(false);
    }
  };

  const [role, setRole] = useState<Role>("citizen");
  const [citizenTab, setCitizenTab] = useState<CitizenTab>("home");
  const [responderTab, setResponderTab] = useState<ResponderTab>("feed");

  const [roleModalVisible, setRoleModalVisible] = useState(false);
  const [reportWizardVisible, setReportWizardVisible] = useState(false);
  const [notificationsVisible, setNotificationsVisible] = useState(false);
  const [notificationsList, setNotificationsList] = useState<NotificationItem[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPreferences>({
    push_enabled: true,
    incident_updates_enabled: true,
    nearby_alerts_enabled: true,
    trusted_contact_alerts_enabled: true,
    critical_override_locked: true,
  });

  const refreshNotifications = useCallback(async () => {
    const [inbox, prefs] = await Promise.all([
      mobileApi.getNotifications(50, false),
      mobileApi.getNotificationPreferences(),
    ]);
    setNotificationsList(inbox.items);
    setUnreadNotificationsCount(inbox.unreadCount);
    setNotificationPrefs(prefs);
  }, []);

  const navigateFromNotificationData = useCallback(
    (data?: Record<string, any>) => {
      const target = String(data?.target_screen || "");
      if (target === "citizen_alerts") {
        setCitizenTab("alerts");
      } else if (target === "citizen_reports") {
        setCitizenTab("reports");
      } else if (target.startsWith("responder_")) {
        setResponderTab("feed");
      }
    },
    []
  );

  // Real Hardware GPS Location State — unlocked and updated in real-time
  const [deviceLocation, setDeviceLocation] = useState<GeoPoint>(BHOPAL_CITY_FALLBACK);
  const deviceLocationRef = useRef<GeoPoint>(BHOPAL_CITY_FALLBACK);
  const [isRealGPS, setIsRealGPS] = useState<boolean>(false);

  useEffect(() => {
    deviceLocationRef.current = deviceLocation;
  }, [deviceLocation]);

  // App Data Store — synchronized with live FastAPI backend
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [alerts, setAlerts] = useState<NearbyAlert[]>([]);
  const [reports, setReports] = useState<CitizenReport[]>([]);
  const [featuredJob, setFeaturedJob] = useState<ResponderJob | null>(null);
  const [resolvedJobs, setResolvedJobs] = useState<ResponderJob[]>([]);
  const [responderProfile, setResponderProfile] = useState<ResponderProfile>({
    unitCode: "F-2",
    unitName: "Fire Unit F-2",
    station: "Bhopal Central Emergency Station",
    crewCount: 4,
    isOnDuty: true,
    availability: "available",
    skills: ["First Aid", "Firefighting", "Rescue Operations"],
    shareLiveLocation: true,
    alertSound: true,
    todayJobsCount: 4,
    avgArrivalMinutes: 3.5,
    acceptanceRatePct: 98,
  });

  // Fetch role-specific data from backend using live GPS coordinates
  const refreshRoleData = async (activeRole: Role, loc: GeoPoint = deviceLocation) => {
    try {
      if (activeRole === "citizen") {
        const [fetchedReports, fetchedAlerts, fetchedContacts] = await Promise.all([
          mobileApi.getCitizenReports(),
          mobileApi.getNearbyAlerts(loc),
          mobileApi.getContacts(),
        ]);
        if (fetchedReports) setReports(fetchedReports);
        if (fetchedAlerts) setAlerts(fetchedAlerts);
        if (fetchedContacts) setContacts(fetchedContacts);
      } else {
        const [assignments, history, prof] = await Promise.all([
          mobileApi.getResponderAssignments(),
          mobileApi.getResponderHistory(),
          mobileApi.getResponderProfile(),
        ]);

        if (prof) setResponderProfile(prof);
        setFeaturedJob(assignments[0] ?? null);
        setResolvedJobs(history);
      }
    } catch (e) {
      console.warn("Backend data refresh warning:", e);
    }
  };

  const handleAuthSuccess = (user: UserProfile, newRole: Role) => {
    setCurrentUser(user);
    setRole(newRole);
    setCitizenTab("home");
    setResponderTab("feed");
    setIsAuthenticated(true);
    setPermissionsModalVisible(true);
    refreshRoleData(newRole, deviceLocationRef.current);
  };

  const handleLogout = useCallback(() => {
    void unregisterPushNotifications();
    mobileRealtime.disconnect();
    mobileApi.logout();
    setCurrentUser(null);
    setIsAuthenticated(false);
    setRole("citizen");
    setCitizenTab("home");
    setResponderTab("feed");
    setContacts([]);
    setAlerts([]);
    setReports([]);
    setFeaturedJob(null);
    setResolvedJobs([]);
    setNotificationsList([]);
    setUnreadNotificationsCount(0);
  }, []);

  useEffect(() => {
    let active = true;
    mobileApi
      .restoreSession()
      .then((restored) => {
        if (!active || !restored) return;
        setCurrentUser(restored.user);
        setRole(restored.role);
        setCitizenTab("home");
        setResponderTab("feed");
        setIsAuthenticated(true);
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return mobileApi.onAuthExpired(() => {
      handleLogout();
    });
  }, [handleLogout]);

  const handleSelectRole = async (_newRole: Role) => {
    // Direct role switching between Citizen and Responder is disabled; user must sign out to switch accounts.
    setRoleModalVisible(true);
  };

  const locationUnsubRef = useRef<(() => void) | null>(null);

  const syncGpsTracking = useCallback(async () => {
    const initial = await mobileLocation.getCurrentLocation();
    if (initial) {
      deviceLocationRef.current = initial;
      setDeviceLocation(initial);
      setIsRealGPS(true);
    }

    if (locationUnsubRef.current) {
      locationUnsubRef.current();
      locationUnsubRef.current = null;
    }

    locationUnsubRef.current = await mobileLocation.startLiveTracking((coords) => {
      deviceLocationRef.current = coords;
      setDeviceLocation(coords);
      setIsRealGPS(true);
    });
  }, []);

  // Real device GPS tracking subscriber — tracks actual hardware coordinates
  useEffect(() => {
    void syncGpsTracking();

    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        void syncGpsTracking();
      }
    });

    return () => {
      sub.remove();
      if (locationUnsubRef.current) {
        locationUnsubRef.current();
        locationUnsubRef.current = null;
      }
    };
  }, [syncGpsTracking]);

  // Auto-broadcast live GPS telemetry to Render backend every 15 s when responder is on duty.
  // This feeds the operator's Live Fleet map via responder.location WebSocket events.
  useEffect(() => {
    if (!isAuthenticated || role !== "responder") return;
    if (!responderProfile.isOnDuty || !responderProfile.shareLiveLocation) return;

    const ping = async () => {
      const loc = deviceLocationRef.current;
      // Skip the Bhopal city-centre fallback if real GPS hasn't been acquired yet
      if (!loc || (!isRealGPS && loc.lat === 23.2599 && loc.lng === 77.4126)) return;
      try {
        await mobileApi.sendLocationPing(loc.lat, loc.lng);
      } catch (e) {
        console.warn("Auto location ping failed:", e);
      }
    };

    // Send immediately on mount / duty-on, then every 15 s
    void ping();
    const interval = setInterval(ping, 15_000);
    return () => clearInterval(interval);
  }, [isAuthenticated, role, responderProfile.isOnDuty, responderProfile.shareLiveLocation, isRealGPS]);

  useEffect(() => {
    if (!isAuthenticated) {
      mobileRealtime.disconnect();
      return;
    }

    refreshRoleData(role, deviceLocationRef.current);
    void refreshNotifications();
    void registerForPushNotifications();
    mobileRealtime.connect();

    const unsubscribeTap = subscribeNotificationResponses((data) => {
      navigateFromNotificationData(data);
      const nid = data?.notification_id ? String(data.notification_id) : "";
      if (nid) {
        void mobileApi.markNotificationRead(nid).then(setUnreadNotificationsCount);
      }
      void refreshNotifications();
    });

    const unsubscribe = mobileRealtime.subscribe((event) => {
      console.log("Realtime event received on mobile:", event);
      if (event.type === "notification.created" && event.payload) {
        const incoming = event.payload as NotificationItem;
        setNotificationsList((prev) => [incoming, ...prev.filter((n) => n.id !== incoming.id)]);
        setUnreadNotificationsCount((c) => c + 1);
        if (incoming.priority === "critical" || incoming.priority === "high") {
          void triggerLocalAlertNotification({
            title: incoming.title,
            body: incoming.body,
            priority: incoming.priority,
            category: incoming.category,
            data: { ...(incoming.data || {}), notification_id: incoming.id },
          });
        }
        return;
      }
      if (role === "citizen") {
        mobileApi.getCitizenReports().then(setReports);
        mobileApi.getNearbyAlerts(deviceLocationRef.current).then(setAlerts);
      } else {
        mobileApi.getResponderAssignments().then((a) => {
          setFeaturedJob(a[0] ?? null);
        });
        mobileApi.getResponderHistory().then((h) => {
          setResolvedJobs(h);
        });
      }
    });

    return () => {
      unsubscribeTap();
      unsubscribe();
      mobileRealtime.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, isAuthenticated]);

  // Citizen Report Creation handler (skips duplicate POST if report already saved by SOS)
  const handleCreateReport = async (
    newRep:
      | CitizenReport
      | {
          category: IncidentCategory;
          title: string;
          text: string;
          locationLabel: string;
          lat?: number;
          lng?: number;
          accuracyMeters?: number;
          source?: "gps" | "manual_map" | "unknown";
          channel?: "sos" | "form" | "voice";
          mediaAssetIds?: string[];
          voiceTranscript?: string;
        }
  ) => {
    if (!("text" in newRep)) {
      setReports((prev) => [newRep, ...prev.filter((r) => r.id !== newRep.id)]);
      return;
    }
    const useSubmittedGps =
      typeof newRep.lat === "number" &&
      typeof newRep.lng === "number" &&
      newRep.source === "gps";
    const resolvedPoint = useSubmittedGps
      ? {
          lat: newRep.lat as number,
          lng: newRep.lng as number,
          accuracyMeters: newRep.accuracyMeters,
          source: "gps" as const,
        }
      : isRealGPS
        ? {
            lat: deviceLocation.lat,
            lng: deviceLocation.lng,
            accuracyMeters: deviceLocation.accuracyMeters,
            source: "gps" as const,
          }
        : {
            source: "unknown" as const,
          };

    try {
      const savedReport = await mobileApi.createReport({
        category: newRep.category,
        title: newRep.title,
        text: newRep.text,
        locationLabel: newRep.locationLabel,
        voiceTranscript: newRep.voiceTranscript,
        channel: newRep.channel || (newRep.voiceTranscript ? "voice" : "form"),
        mediaAssetIds: newRep.mediaAssetIds,
        ...resolvedPoint,
      });
      setReports((prev) => [savedReport, ...prev]);
    } catch (e) {
      console.warn("Failed to create report on backend, using fallback", e);
      const reportItem: CitizenReport = {
        id: `rep_${Date.now()}`,
        title: newRep.title,
        category: newRep.category,
        timestamp: "Just now",
        status: "in_review",
        statusLabel: "In review",
        currentStep: 2,
        stepDetails: "Received by control room. Triage & proximity matching in progress.",
        locationLabel: resolvedPoint.source === "gps" ? newRep.locationLabel : "LOCATION UNKNOWN — Call Citizen",
        voiceTranscript: newRep.voiceTranscript,
        ...(resolvedPoint.source === "gps"
          ? { location: { lat: resolvedPoint.lat, lng: resolvedPoint.lng } }
          : {}),
      };
      setReports((prev) => [reportItem, ...prev]);
    }
  };

  // Contact Handlers
  const handleAddContact = async (contactInput: { name: string; phone: string; relation: string }) => {
    const saved = await mobileApi.addContact(contactInput);
    setContacts((prev) => [saved, ...prev]);
  };

  const handleDeleteContact = async (id: string) => {
    await mobileApi.deleteContact(id);
    setContacts((prev) => prev.filter((c) => c.id !== id));
  };

  // Duty Toggle Handler
  const handleToggleDuty = async (val: boolean) => {
    setResponderProfile((prev) => ({
      ...prev,
      isOnDuty: val,
      availability: val ? "available" : "off_duty",
    }));
    try {
      await mobileApi.updateDuty(val, val ? "available" : "off_duty");
    } catch (e) {
      console.warn("Duty toggle sync warning", e);
    }
  };

  // Responder Job Offer Accept handler
  const handleAcceptJob = async (job: ResponderJob) => {
    try {
      await mobileApi.respondToOffer(job.id, true);
      setFeaturedJob({
        ...job,
        status: "accepted",
      });
      setResponderTab("nav");
    } catch (e) {
      console.warn("Failed to accept offer on backend:", e);
      Alert.alert("Offer Sync Error", "Could not accept dispatch offer. It may have expired.");
    }
  };

  // Responder Job Offer Decline handler
  const handleDeclineJob = async (job: ResponderJob) => {
    try {
      await mobileApi.respondToOffer(job.id, false);
      setFeaturedJob(null);
      const history = await mobileApi.getResponderHistory();
      setResolvedJobs(history);
    } catch (e) {
      console.warn("Failed to decline offer on backend:", e);
      Alert.alert("Offer Sync Error", "Could not decline dispatch offer on server.");
    }
  };

  // Responder En Route Transition
  const handleMarkEnRoute = () => {
    setFeaturedJob((prev) => (prev ? { ...prev, status: "en_route" } : null));
  };

  // Responder On Scene Arrived
  const handleMarkArrived = () => {
    setFeaturedJob((prev) => (prev ? { ...prev, status: "arrived" } : null));
  };

  // Responder Mission Completed
  const handleMarkCompleted = async () => {
    if (featuredJob) {
      setResolvedJobs((prev) => [{ ...featuredJob, status: "completed" }, ...prev]);
      setFeaturedJob(null);
      setResponderTab("feed");
      try {
        const [assignments, history] = await Promise.all([
          mobileApi.getResponderAssignments(),
          mobileApi.getResponderHistory(),
        ]);
        setFeaturedJob(assignments[0] ?? null);
        setResolvedJobs(history);
      } catch (e) {
        console.warn("Failed to refresh responder history:", e);
      }
    }
  };

  const renderActiveScreen = () => {
    if (role === "citizen") {
      switch (citizenTab) {
        case "home":
          return (
            <CitizenHomeScreen
              currentLocation={isRealGPS ? deviceLocation : undefined}
              isRealGPS={isRealGPS}
              onReportCreated={handleCreateReport}
              onNavigateToReports={() => setCitizenTab("reports")}
            />
          );
        case "alerts":
          return (
            <CitizenAlertsScreen
              currentLocation={deviceLocation}
              alerts={alerts}
              onOpenReportWizard={() => setReportWizardVisible(true)}
            />
          );
        case "reports":
          return (
            <CitizenMyReportsScreen
              reports={reports}
              onRefresh={() => mobileApi.getCitizenReports().then(setReports)}
              onOpenReportWizard={() => setReportWizardVisible(true)}
            />
          );
        case "contacts":
          return (
            <CitizenContactsScreen
              contacts={contacts}
              onAddContact={handleAddContact}
              onDeleteContact={handleDeleteContact}
            />
          );
      }
    } else {
      switch (responderTab) {
        case "feed":
          return (
            <ResponderFeedScreen
              currentLocation={deviceLocation}
              isOnDuty={responderProfile.isOnDuty}
              onToggleDuty={handleToggleDuty}
              featuredJob={featuredJob}
              resolvedJobs={resolvedJobs}
              onAcceptJob={handleAcceptJob}
              onDeclineJob={handleDeclineJob}
              unitCode={responderProfile.unitCode}
              unitName={responderProfile.unitName}
            />
          );
        case "nav":
          return (
            <ResponderActiveNavScreen
              currentLocation={deviceLocation}
              activeJob={featuredJob}
              onMarkEnRoute={handleMarkEnRoute}
              onMarkArrived={handleMarkArrived}
              onMarkCompleted={handleMarkCompleted}
              onGoToFeed={() => setResponderTab("feed")}
              unitCode={responderProfile.unitCode}
              unitName={responderProfile.unitName}
            />
          );
        case "history":
          return (
            <ResponderHistoryScreen
              todayJobsCount={responderProfile.todayJobsCount || resolvedJobs.length}
              avgArrivalMinutes={responderProfile.avgArrivalMinutes}
              acceptanceRatePct={responderProfile.acceptanceRatePct}
              historyJobs={resolvedJobs}
              unitLabel={`${responderProfile.unitName} (${responderProfile.unitCode}) · ${responderProfile.station}`}
              onRefresh={() => mobileApi.getResponderHistory().then(setResolvedJobs)}
            />
          );
        case "status":
          return (
            <ResponderStatusScreen
              currentLocation={deviceLocation}
              profile={responderProfile}
              onUpdateProfile={(updated) =>
                setResponderProfile({ ...responderProfile, ...updated })
              }
            />
          );
      }
    }
  };

  const activeTab = role === "responder" ? responderTab : citizenTab;
  const handleTabChange = (t: any) => {
    if (role === "responder") {
      setResponderTab(t);
    } else {
      setCitizenTab(t);
    }
  };

  const headerSubtitle =
    role === "citizen"
      ? isRealGPS
        ? `📍 GPS ${deviceLocation.lat.toFixed(4)}, ${deviceLocation.lng.toFixed(4)}`
        : "Acquiring GPS Signal..."
      : responderProfile.isOnDuty
      ? isRealGPS
        ? `On Duty · GPS ${deviceLocation.lat.toFixed(4)}, ${deviceLocation.lng.toFixed(4)}`
        : "On Duty · Telemetry Active"
      : "Off Duty";

  if (restoringSession) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.safeContainer} edges={["top", "bottom"]}>
          <StatusBar style="dark" />
          <View style={styles.restoreSplash}>
            <ActivityIndicator size="large" color={COLORS.brandBlue} />
            <Text style={styles.restoreText}>Restoring ResQAI session...</Text>
          </View>
          <AppUpdateModal
            visible={updateModalVisible}
            update={availableUpdate}
            installing={installingUpdate}
            errorMsg={updateError}
            onUpdateNow={() => void handleInstallUpdate()}
            onDismiss={() => {
              updateDismissedRef.current = true;
              setUpdateModalVisible(false);
            }}
          />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (!isAuthenticated) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.safeContainer} edges={["top", "bottom"]}>
          <StatusBar style="dark" />
          <AuthScreen onAuthSuccess={handleAuthSuccess} />
          <AppUpdateModal
            visible={updateModalVisible}
            update={availableUpdate}
            installing={installingUpdate}
            errorMsg={updateError}
            onUpdateNow={() => void handleInstallUpdate()}
            onDismiss={() => {
              updateDismissedRef.current = true;
              setUpdateModalVisible(false);
            }}
          />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safeContainer} edges={["top", "bottom"]}>
        <StatusBar style="dark" />

        {/* Unified App Header with Role Switcher (Citizen <-> First Responder) */}
        <SafeHeader
          role={role}
          subtitle={headerSubtitle}
          unreadNotificationsCount={unreadNotificationsCount}
          onNotificationsPress={() => setNotificationsVisible(true)}
          onRoleSwitchPress={() => setRoleModalVisible(true)}
        />

        {/* Main Screen Body */}
        <View style={styles.bodyContainer}>{renderActiveScreen()}</View>

        {/* Bottom Tab Navigation Bar */}
        <BottomNav
          role={role}
          activeTab={activeTab}
          onTabChange={handleTabChange}
        />

        {/* Global Report Creation Wizard Modal */}
        <ReportWizardModal
          visible={reportWizardVisible}
          currentLocation={isRealGPS ? deviceLocation : undefined}
          onClose={() => setReportWizardVisible(false)}
          onSubmit={(rep) => {
            handleCreateReport(rep);
            setCitizenTab("reports");
          }}
        />

        {/* Role Switcher & Account Modal (Citizen <-> First Responder) */}
        <RoleSwitcherModal
          visible={roleModalVisible}
          currentRole={role}
          currentUser={currentUser}
          onLogout={handleLogout}
          onSelectRole={(newRole) => {
            void handleSelectRole(newRole);
          }}
          onClose={() => setRoleModalVisible(false)}
        />

        {/* Device Permissions Onboarding Modal */}
        <PermissionsModal
          visible={permissionsModalVisible}
          onComplete={() => {
            setPermissionsModalVisible(false);
            void syncGpsTracking();
          }}
        />

        {/* Notification Inbox & Preferences Modal */}
        <NotificationInboxModal
          visible={notificationsVisible}
          notifications={notificationsList}
          unreadCount={unreadNotificationsCount}
          preferences={notificationPrefs}
          onClose={() => setNotificationsVisible(false)}
          onRefresh={() => void refreshNotifications()}
          onMarkRead={(item) => {
            setNotificationsList((prev) =>
              prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n))
            );
            if (!item.is_read) {
              setUnreadNotificationsCount((c) => Math.max(0, c - 1));
              void mobileApi.markNotificationRead(item.id).then(setUnreadNotificationsCount);
            }
            setNotificationsVisible(false);
            navigateFromNotificationData(item.data);
          }}
          onMarkAllRead={() => {
            setNotificationsList((prev) => prev.map((n) => ({ ...n, is_read: true })));
            setUnreadNotificationsCount(0);
            void mobileApi.markAllNotificationsRead();
          }}
          onDismiss={(id) => {
            setNotificationsList((prev) => prev.filter((n) => n.id !== id));
            void mobileApi.dismissNotification(id).then(setUnreadNotificationsCount);
          }}
          onUpdatePreferences={async (patch) => {
            setNotificationPrefs((prev) => ({ ...prev, ...patch }));
            const updated = await mobileApi.updateNotificationPreferences(patch);
            setNotificationPrefs(updated);
          }}
        />

        {/* Google Play-style Incremental OTA / APK Update Modal */}
        <AppUpdateModal
          visible={updateModalVisible}
          update={availableUpdate}
          installing={installingUpdate}
          errorMsg={updateError}
          onUpdateNow={() => void handleInstallUpdate()}
          onDismiss={() => {
            updateDismissedRef.current = true;
            setUpdateModalVisible(false);
          }}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeContainer: {
    flex: 1,
    backgroundColor: COLORS.surface,
  },
  bodyContainer: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  restoreSplash: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    backgroundColor: COLORS.background,
  },
  restoreText: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
});
