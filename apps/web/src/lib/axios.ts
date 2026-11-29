import axios from "axios";
import { apiConfig } from "@/config/api.config";
import { refreshSessionTokens } from "@/lib/authRefresh";

export const http = axios.create({
  baseURL: apiConfig.baseUrl,
  timeout: apiConfig.requestTimeoutMs,
});

http.interceptors.request.use((config) => {
  const raw = localStorage.getItem("sg.tokens");
  if (raw) {
    try {
      const tokens = JSON.parse(raw) as { accessToken: string };
      if (tokens.accessToken) {
        config.headers.Authorization = `Bearer ${tokens.accessToken}`;
      }
    } catch {
      // ignore
    }
  }
  config.headers["X-Request-Id"] = crypto.randomUUID();
  return config;
});

http.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
      if (originalRequest.url?.includes("/auth/refresh") || originalRequest.url?.includes("/auth/login")) {
        return Promise.reject(error);
      }

      originalRequest._retry = true;
      const authHeader = String(originalRequest.headers?.Authorization || "");
      const staleAccess = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
      const freshToken = await refreshSessionTokens(staleAccess);
      if (freshToken) {
        originalRequest.headers.Authorization = `Bearer ${freshToken}`;
        return http(originalRequest);
      }
    }
    return Promise.reject(error);
  }
);
