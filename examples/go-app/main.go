package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
)

func main() {
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "Hello from Go on Slipway")
	})
	log.Fatal(http.ListenAndServe(":"+os.Getenv("PORT"), nil))
}
