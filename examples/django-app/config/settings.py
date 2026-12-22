import os

# Set SECRET_KEY in the project's settings on Slipway for a real app.
SECRET_KEY = os.getenv("SECRET_KEY", "only-for-this-example")
DEBUG = False
ALLOWED_HOSTS = ["localhost", ".localhost"]
ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
