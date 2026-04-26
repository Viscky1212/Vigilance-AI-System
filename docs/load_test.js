/**
 * k6 load test for Surveillance API
 * Run: k6 run load_test.js
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const incidentListTrend = new Trend('incident_list_duration');
const resolveTrend = new Trend('resolve_duration');

export const options = {
    stages: [
        { duration: '30s', target: 50 },    // ramp up
        { duration: '2m', target: 200 },    // sustained load
        { duration: '1m', target: 500 },    // spike
        { duration: '30s', target: 0 },     // ramp down
    ],
    thresholds: {
        http_req_duration: ['p(99)<500'],   // 99th percentile < 500ms
        errors: ['rate<0.01'],              // Error rate < 1%
    },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';

export default function () {
    // List incidents
    const listRes = http.get(`${BASE_URL}/api/v1/incidents?limit=50`);
    check(listRes, { 'incidents status 200': (r) => r.status === 200 });
    errorRate.add(listRes.status !== 200);
    incidentListTrend.add(listRes.timings.duration);

    sleep(0.5);

    // List cameras
    const camRes = http.get(`${BASE_URL}/api/v1/cameras`);
    check(camRes, { 'cameras status 200': (r) => r.status === 200 });
    errorRate.add(camRes.status !== 200);

    sleep(0.5);

    // Health check
    const healthRes = http.get(`${BASE_URL}/actuator/health`);
    check(healthRes, { 'health status 200': (r) => r.status === 200 });

    sleep(1);
}
