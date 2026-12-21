import os

from fastapi import FastAPI

app = FastAPI()


@app.get("/")
def home():
    return {"message": os.getenv("GREETING", "Hello from FastAPI on Slipway")}
