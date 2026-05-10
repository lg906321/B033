package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/shirou/gopsutil/v3/cpu"
	"github.com/shirou/gopsutil/v3/mem"
)

var (
	serverName string
	serverID   string

	cpuUsageGauge = prometheus.NewGaugeVec(
		prometheus.GaugeOpts{
			Name: "server_cpu_usage",
			Help: "CPU usage percentage",
		},
		[]string{"server_name", "server_id"},
	)

	memoryUsageGauge = prometheus.NewGaugeVec(
		prometheus.GaugeOpts{
			Name: "server_memory_usage",
			Help: "Memory usage percentage",
		},
		[]string{"server_name", "server_id"},
	)
)

func init() {
	prometheus.MustRegister(cpuUsageGauge)
	prometheus.MustRegister(memoryUsageGauge)
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func collectMetrics() {
	for {
		cpuPercent, err := cpu.Percent(time.Second, false)
		if err != nil {
			log.Printf("Error collecting CPU usage: %v", err)
		} else if len(cpuPercent) > 0 {
			cpuUsageGauge.WithLabelValues(serverName, serverID).Set(cpuPercent[0])
		}

		memStats, err := mem.VirtualMemory()
		if err != nil {
			log.Printf("Error collecting memory usage: %v", err)
		} else {
			memoryUsageGauge.WithLabelValues(serverName, serverID).Set(memStats.UsedPercent)
		}

		time.Sleep(10 * time.Second)
	}
}

func infoHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{
		"server_name": "` + serverName + `",
		"server_id": "` + serverID + `"
	}`))
}

func main() {
	port := flag.String("port", "8080", "Server port")
	flag.StringVar(&serverName, "name", "game-server-1", "Server name for identification")
	flag.StringVar(&serverID, "id", "server-001", "Unique server ID")
	flag.Parse()

	if envPort := os.Getenv("PORT"); envPort != "" {
		*port = envPort
	}
	if envName := os.Getenv("SERVER_NAME"); envName != "" {
		serverName = envName
	}
	if envID := os.Getenv("SERVER_ID"); envID != "" {
		serverID = envID
	}

	go collectMetrics()

	mux := http.NewServeMux()
	mux.Handle("/metrics", promhttp.Handler())
	mux.HandleFunc("/info", infoHandler)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("Game Server Monitor Agent\n" +
			"Endpoints:\n" +
			"  /metrics - Prometheus metrics\n" +
			"  /info    - Server info\n\n" +
			"Server: " + serverName + " (" + serverID + ")"))
	})

	handler := corsMiddleware(mux)

	addr := ":" + *port
	log.Printf("Game Server Monitor Agent starting on %s", addr)
	log.Printf("Server: %s (%s)", serverName, serverID)
	log.Fatal(http.ListenAndServe(addr, handler))
}
