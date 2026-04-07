# Trace Energy - Backend Developer Technical Test

## Aim:

You are tasked to build a simple dashboard and most importantly a data pipeline which will be run in the client VPS as a micro service using docker. 

## Data Pipeline:

The data pipeline needs to be running close to realtime. It needs to have the following functionality: 

1. It needs to poll and extract telemetry data from a set of devices every 5 minutes from the hour. 
   
   1. For example if the current time is 1:03 then it needs to poll at 1:05, then 1:10, etc. 
   
   2. The set of devices and meters can be found through the following rest api:
      
      1. https://data-gen-api.trace-energy.cloud/docs (for swagger doc)
   
   3. Furthermore a sqlite db containing the list of consumers, devices and meters are also provided with this instruction. This is the list of consumers, devices and meters that the rest api will provide telemetry data for.

2. Once it is polling the telemetry data it will need to store the data same sqlite database. Therefore extend the sqlite db schema to store the telemetry datapoint as timeseries.
   
Since there will be multiple device telemetry being pulled in close to realtime you will need to make sure that no polling data goes missing (unless the rest api indicates missing data). Therefore you will need to determine an appropriate tech stack such as using RabbitMQ/Redis for queueing incoming polling data and Celery for workers to process and store the data in the database. You are not bound by the suggested tech stack so feel free to choose a different tech stack. **However you will need to justfiy and answer questions on why you chose the tech stack.**

## Dashboard:

Once you have built the data pipeline you will then need to link this to a streamlit dashboard to view the data in realtime.

The dashboard needs to contain the following ui elements.

1. summary cards with the following info:
   1. Number of devices that was last polled successfully out of total number of devices
   2. Number of meters that was last polled successfully out of total number of meters

2. A chart with drop down menu for selecting the device or meter and a date picker that allows you to pull historical telemetry data for a given day a 5 minute granularity for a device or a meter. See the rest api to on how to call the historical data.
   1. **NOTE:** the historical data will not be at every 5 minutes and will have missing values. Therfore you will need to apply some sort of interpolation to resample the data at every 5 minutes of the hour. 
   2. Make sure to display on the chart both the raw data (with missing values) as bars and the resampled data as a line.

## Things to take into account:

- We will be testing your code for correctness, simplicity. **Therefore please sufficiently comment your code so that we can read it.**

- We will need to also run your data pipeline and the streamlit dashboard over a period of time to see if it is functioning correctly. **Therefore please provide ample comments and readme instructions on how to deploy your code**

- Feel free to use your preferred AI tools to assist you in this task. **However please make sure you have fully reviewed the code it has generated and that you know exactly what it has written.**

Do not hesitate to reach out if you have any questions immediately. 

We wish you goodluck with the task!! 